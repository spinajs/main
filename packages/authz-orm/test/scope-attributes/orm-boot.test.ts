import { expect } from 'chai';
import 'mocha';

import { freshProcess } from '../support/fresh-process.js';

/** Registers DbScopeAttributeStore by class under both of its tokens and resolves them. */
const resolveStores = (migrate: boolean) =>
  freshProcess({
    migrate,
    imports: ["import { ScopeAttributeStore, WritableScopeAttributeStore } from '@spinajs/authz';", "import { DbScopeAttributeStore } from '@spinajs/authz-orm';"],
    register: ['DI.register(DbScopeAttributeStore).as(ScopeAttributeStore);', 'DI.register(DbScopeAttributeStore).as(WritableScopeAttributeStore);'],
    body: [
      '  const read = await DI.resolve(ScopeAttributeStore);',
      '  result.orm = DI.get(Orm) !== undefined;',
      '  result.same = read === (await DI.resolve(WritableScopeAttributeStore));',
      "  result.attributes = await read.get({ type: 'org', id: '7' });",
    ],
  });

describe('DbScopeAttributeStore registered by class, in a process that has not resolved the Orm', function () {
  this.timeout(120_000);

  it('resolving it resolves the Orm; both tokens give the one instance, which reads the table', async () => {
    expect(await resolveStores(true)).to.deep.eq({ orm: true, same: true, attributes: {} });
  });

  it('on a database migrate-up never ran on, resolving it refuses and names migrate-up', async () => {
    expect((await resolveStores(false)).error).to.match(/^PendingMigrationsException: .*npx spinajs migrate-up/);
  });
});
