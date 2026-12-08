import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { RawQuery } from '@spinajs/orm';
import type { ICompilerOutput, ISelectQueryBuilder } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { bootUow, registerUowConnection, rows, UowClient, UowOrder } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

/** Each hydrated order as [Id, Total]: a key taken from the joined client shows as a wrong pair. */
const own = (orders: ReadonlyArray<UowOrder>) => orders.map((o) => [Number(o.Id), Number(o.Total)]).sort((a, b) => a[0] - b[0]);

const CLIENT = (on: string) => RawQuery.create(`\`uow_client\` as \`c\` ON \`c\`.\`Id\` = \`${on}\`.\`client_id\``);

type Entry = [string, () => ISelectQueryBuilder<UowOrder[]>];

// Every way a model query gets its own `*`; none of them names an alias.
const entries: Entry[] = [
  ['Model.where()', () => UowOrder.where('Total', '>', 0)],
  ['Model.select()', () => UowOrder.select()],
  ['Model.all()', () => UowOrder.all()],
  ["query().select('*')", () => UowOrder.query().select('*')],
];

const ALL = [
  [1, 10],
  [2, 20],
  [3, 30],
];

// Clients 1 acme, 2 globex; orders 1 (10, client 2), 2 (20, client 2), 3 (30, client 1): no order shares its key with
// its client.
describe("a model's own * beside a raw join reads the model's table only", function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'globex' });
    for (const [Total, client_id] of [[10, 2], [20, 2], [30, 1]]) {
      await UowOrder.insert({ Total, client_id });
    }
  });

  afterEach(() => DI.clearCache());

  for (const [name, make] of entries) {
    it(`${name} with an inner, a left and a right raw join`, async () => {
      expect(own(await make().innerJoin(CLIENT('uow_order')))).to.deep.equal(ALL);
      expect(own(await make().leftJoin(CLIENT('uow_order')))).to.deep.equal(ALL);
      expect(own(await make().rightJoin(CLIENT('uow_order')))).to.deep.equal(ALL);
      expect(sql(make().innerJoin(CLIENT('uow_order')))).to.match(/^SELECT `uow_order`\.\* FROM `uow_order` INNER JOIN `uow_client` as `c`/);
    });

    it(`${name} with an alias and a raw join`, async () => {
      const query = make().setAlias('o').innerJoin(CLIENT('o'));
      expect(sql(query)).to.match(/^SELECT `o`\.\* FROM `uow_order` as `o` INNER JOIN/);
      expect(own(await query)).to.deep.equal(ALL);
    });
  }

  it('update() of an order read beside a raw join writes its own row', async () => {
    const [order] = await UowOrder.where('Total', 30).innerJoin(CLIENT('uow_order'));
    order.Total = 31;
    await order.update();

    expect((await rows<{ Id: number; Total: number }>('uow_order')).map((r) => [Number(r.Id), Number(r.Total)])).to.deep.equal([
      [1, 10],
      [2, 20],
      [3, 31],
    ]);
  });

  it('leaves a query without a join as it was', () => {
    expect(sql(UowOrder.select())).to.eq('SELECT * FROM `uow_order`');
    expect(sql(UowOrder.where('Total', 10))).to.eq('SELECT * FROM `uow_order` WHERE `Total` = ?');
  });

  it('reads joined columns the caller names, and refuses a joined column under a model column name', async () => {
    const named = await UowOrder.query()
      .select('*')
      .select(RawQuery.create('`c`.`Name` as `ClientName`'))
      .where('Total', 30)
      .innerJoin(CLIENT('uow_order'))
      .asRaw<Array<Record<string, unknown>>>();
    expect(named).to.deep.equal([{ Id: 3, Total: 30, client_id: 1, ClientName: 'acme' }]);

    const refused = UowOrder.query()
      .select('*')
      .innerJoin('Client', function () {}, function () {
        this.select('Id');
      });
    await expect(refused).to.be.rejectedWith(InvalidArgument, /selects Id, a column UowOrder has too/);
  });
});
