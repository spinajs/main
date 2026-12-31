import { DI } from '@spinajs/di';
import { UpdateQueryBuilder, writeTargetKeys } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, UowOrder } from './uowFixture.js';

describe('the keys a write reaches, read before it runs', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowOrder.insert({ Total: 10, client_id: 1 });
    await UowOrder.insert({ Total: 20, client_id: 1 });
    await UowOrder.insert({ Total: 10, client_id: 2 });
  });

  afterEach(() => DI.clearCache());

  it('are those of the rows an update with an OR and a row scope changes', async () => {
    const update = UowOrder.update({ Total: 99 });
    if (!(update instanceof UpdateQueryBuilder)) throw new Error('not an update builder');
    update.where('Total', 10).orWhere('Total', 20).where('client_id', 1);
    // what the ORM and a tenant filter set on a condition of their own: it is ANDed with the caller's conditions as a group
    update.Statements[2].Scope = true;

    const { statements, restore } = captureStatements();
    let keys: string[];
    try {
      keys = await writeTargetKeys(update, 'Id');
      await update;
    } finally {
      restore();
    }

    const where = 'WHERE ( `Total` = ? OR `Total` = ? ) AND `client_id` = ?';
    expect(statements.map((s) => s.expression)).to.deep.equal([`SELECT \`Id\` FROM \`uow_order\` ${where}`, `UPDATE \`uow_order\` SET \`Total\` = ? ${where}`]);
    const changed = await UowOrder.where('Total', 99);
    expect(keys).to.deep.equal(changed.map((o) => String(o.Id)));
  });
});
