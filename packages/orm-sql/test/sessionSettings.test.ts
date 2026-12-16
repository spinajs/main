import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import '@spinajs/log';

import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { NotSupported } from '@spinajs/exceptions';
import { ConnectionSessionSettings, Orm, SessionSettingsQueryBuilder } from '@spinajs/orm';

import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

function connection() {
  return DI.get(Orm)!.Connections.get('sqlite')!;
}

class FixedSettings extends ConnectionSessionSettings {
  async settings() {
    return { 'spina.a': '1' };
  }
}

describe('session settings on a dialect without them', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.unregister(FixedSettings);
    DI.uncache(ConnectionSessionSettings);
    DI.clearCache();
  });

  it('refuses to compile them, naming the settings', () => {
    const builder = connection().Container.resolve(SessionSettingsQueryBuilder, [connection(), { 'spina.a': '1' }]);
    expect(() => builder.toDB()).to.throw(NotSupported, /spina\.a/);
  });

  it('fails a transaction instead of running it without them', async () => {
    DI.register(FixedSettings).as(ConnectionSessionSettings);
    let ran = false;
    await expect(connection().transaction(async () => (ran = true))).to.be.rejectedWith(NotSupported);
    expect(ran).to.equal(false);
  });

  it('refuses a condition on a session setting, naming the setting', () => {
    const query = connection().select().from('docs').whereInSessionList('owner', 'spina.keys');
    expect(() => query.toDB()).to.throw(NotSupported, /spina\.keys/);
    const records = connection().select().from('docs').whereInSessionRecords({ id: 'owner_id' }, 'spina.people');
    expect(() => records.toDB()).to.throw(NotSupported, /spina\.people/);
  });

  it('refuses a row level security policy', () => {
    const schema = connection().schema();
    const policy = schema.createPolicy('p', 'docs', (p) => {
      p.where('a', 1);
    });
    expect(() => policy.toDB()).to.throw(NotSupported, /row level security/);
    expect(() => schema.dropPolicy('p', 'docs').toDB()).to.throw(NotSupported, /row level security/);
  });

  it('refuses to switch row level security', () => {
    expect(() => connection().schema().rowSecurity('docs').enable().toDB()).to.throw(NotSupported, /row level security \(docs\)/);
  });

  it('refuses a column compared with a setting, a role test and a policy read', () => {
    expect(() => connection().select().from('docs').whereColumnIsSessionSetting('tenant_id', 'spina.tenant').toDB()).to.throw(NotSupported, /spina\.tenant/);
    expect(() => connection().select().from('docs').whereMemberOfRole('ops').toDB()).to.throw(NotSupported, /ops/);
    expect(() => connection().select().from('docs').wherePolicyExists('docs').toDB()).to.throw(NotSupported, /docs/);
  });
});
