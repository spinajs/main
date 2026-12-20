import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-pglite';
import type { AuthzTx } from '@spinajs/authz';
import { AUTHZ_POLICY_TABLE, DbPolicyStore, PolicyRecord } from '@spinajs/authz-abac';
import { DI } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';
import { HistoryCoverage, historyOf } from '@spinajs/orm-history';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { useTestApp } from '@spinajs/testing';

import '../../src/abac/index.js';
import { policyOfRow } from '../../src/abac/rows.js';
import { user } from '../support/abac.js';
import { TEST_CONFIG, driverOf } from '../support/db.js';

const PGLITE = { Driver: 'orm-driver-pglite', Name: 'main', Filename: ':memory:' };

// PostgreSQL keeps 'infinity' in a timestamp, which DbPolicyStore refuses to read; the trail must not read it as no expiry.
describe('@spinajs/authz-replay/abac: a policy expiry the driver cannot read (pglite)', function () {
  this.timeout(120_000);
  const app = useTestApp(() => ({ config: { ...TEST_CONFIG, db: { ...TEST_CONFIG.db, DefaultConnection: 'main', Connections: [PGLITE], Aliases: { authz: 'main', 'authz-audit': 'main' } } } }));

  it('reads a policy row whose expires_at is -infinity as unreadable, never as a policy that does not expire', async () => {
    const { orm } = await migrateTestDatabase(app().container);
    await DI.resolve(HistoryCoverage).record([PolicyRecord]);
    const driver = driverOf(orm, 'authz');
    await driver.transaction((tx: OrmDriver) => new DbPolicyStore().put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] }, user('root'), { driver: tx } satisfies AuthzTx));
    await driver.schema().raw(`UPDATE ${AUTHZ_POLICY_TABLE} SET expires_at = '-infinity' WHERE id = 'everyone'`, []);

    const image = (await historyOf(PolicyRecord).current(['everyone'])).get('everyone');

    expect(policyOfRow(image)).to.deep.equal({ unreadable: 'authz_policy: the expires_at of policy "everyone" is not a datetime the store can read' });
  });
});
