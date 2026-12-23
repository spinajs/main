import { expect } from 'chai';
import { UserSessionExternalKey_2026_10_21_00_01_00, UserSessionTenant_2026_12_04_00_00_00 } from '../src/index.js';
import { bootStore, disposeStore, sessionConnection } from './support.js';

const columns = async (): Promise<string[]> => (await (await sessionConnection()).schema().tableInfo('user_sessions')).map((c) => c.Name);

describe('session-provider-db migrations down()', function () {
  this.timeout(60000);

  after(async () => {
    await disposeStore();
  });

  it('drops the Tenant and ExternalKey columns and adds them again', async () => {
    await bootStore();
    const connection = await sessionConnection();
    const externalKey = new UserSessionExternalKey_2026_10_21_00_01_00();
    const tenant = new UserSessionTenant_2026_12_04_00_00_00();

    await tenant.down(connection);
    await externalKey.down(connection);
    expect(await columns()).to.not.include.any.members(['ExternalKey', 'Tenant']);

    await externalKey.up(connection);
    await tenant.up(connection);
    expect(await columns()).to.include.members(['ExternalKey', 'Tenant']);
  });
});
