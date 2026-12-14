import { DI } from '@spinajs/di';
import type { ICompilerOutput } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, UowClient, UowOrder } from './uowFixture.js';

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

// Orders 1-4 total 10, 20, 30, 40 (clients acme, globex, acme, globex).
describe('setAlias() after mergeBuilder() of a builder with a join and a condition', function () {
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

  it('moves the merged join and condition to the new alias', async () => {
    const query = UowOrder.query();
    query.mergeBuilder(
      UowOrder.where('Total', '>', 15).innerJoin('Client', function () {
        this.where('Name', 'acme');
      }),
    );
    query.setAlias('k');

    expect((await query).map((o) => o.Id)).to.deep.equal([3]);
    expect(sql(query)).to.contain('FROM `uow_order` as `k` INNER JOIN `uow_client` as `$UowClient$` ON `k`.`client_id` = `$UowClient$`.`Id`').and.to.contain('WHERE `k`.`Total` > ?');
  });

  it('moves them on a clone() of a compiled query too', async () => {
    const query = UowOrder.query();
    query.mergeBuilder(
      UowOrder.where('Total', '>', 15).innerJoin('Client', function () {
        this.where('Name', 'acme');
      }),
    );
    query.toDB();

    expect((await query.clone().setAlias('k')).map((o) => o.Id)).to.deep.equal([3]);
  });
});
