import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import { ModelBase, Orm } from '@spinajs/orm';
import { TenantRegistry, currentTenant, runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import type { TenantRecord, TenantState } from '@spinajs/tenancy';
import { DbTenantRegistry, Tenant } from '@spinajs/tenancy-orm';

import { PersonalDataScope, PrivacyConfigError, privacy } from '../../src/index.js';
import { TenantPersonalDataScope } from '../../src/tenancy/index.js';
import { User } from '../models/shop.js';
import { Member, MemberNote } from '../models/tenancy.js';
import { PvOrder, PvUser, PvVisit } from '../models/placed.js';
import { boot, shutdown } from '../support/db.js';
import { bootPv } from '../support/placed.js';
import type { PvApp } from '../support/placed.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** Row isolation without a tenant column: `TenantModels.of()` throws for it. */
class Unservable extends ModelBase<Unservable> {}

class SubMember extends Member {}

describe('TenantPersonalDataScope', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it('is the PersonalDataScope once @spinajs/privacy/tenancy is imported, and the tenancy-orm refusal no longer fires', async () => {
    await boot({ scope: false });
    expect(DI.resolve(PersonalDataScope)).to.be.instanceOf(TenantPersonalDataScope);
    expect((await privacy().export({ type: 'users', id: 42 })).subject).to.eq('users:42');
  });

  it('tells tenant models from global ones, also one whose options cannot be served', async () => {
    await boot({
      scope: false,
      extra: Member,
      register: () => {
        Tenant()(Member);
        Tenant({ column: false })(Unservable);
      },
    });
    const scope = DI.resolve(PersonalDataScope);
    expect([scope.isTenantModel(Member), scope.isTenantModel(SubMember), scope.isTenantModel(User), scope.isTenantModel(Unservable)]).to.deep.eq([true, true, false, true]);
  });

  it('reads the tenant scope of @spinajs/tenancy', async () => {
    await boot({ scope: false });
    const scope = DI.resolve(PersonalDataScope);
    expect([scope.currentTenant(), scope.acrossTenants()]).to.deep.eq([undefined, false]);
    expect(await runInTenant('acme', () => Promise.resolve([scope.currentTenant(), scope.acrossTenants()]))).to.deep.eq(['acme', false]);
    expect(await runAcrossTenants('test', () => Promise.resolve(scope.acrossTenants()))).to.eq(true);
  });

  it('keeps the refusal of a tenant-model subject that reaches a global model', async () => {
    await boot({ scope: false, extra: [Member, MemberNote], register: () => Tenant()(Member) });
    const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!driver) throw new Error('no sqlite connection');
    for (const tenant of ['acme', 'globex']) await runInTenant(tenant, async () => await driver.insert().into('members').values([{ Id: 42, tenant_id: tenant, Email: `ann@${tenant}.example` }]));
    await driver.insert().into('member_notes').values([{ Id: 1, MemberId: 42, Text: 'acme' }, { Id: 2, MemberId: 42, Text: 'globex' }]);
    await expect(runInTenant('acme', () => privacy().erase({ type: 'members', id: 42 }, { allowUnreachable: true }))).to.be.rejectedWith(PrivacyConfigError, /global models MemberNote/);
  });
});

let registryFailsAfter: number | undefined;

/** Fails in forEachTenant's listing of the visited tenants, after `registryFailsAfter` of them. */
class FailingRegistry extends DbTenantRegistry {
  public async *list(filter?: { states?: TenantState[] }): AsyncIterable<TenantRecord> {
    let listed = 0;
    for await (const tenant of super.list(filter)) {
      if (registryFailsAfter !== undefined && filter?.states?.includes('active') && !filter.states.includes('deleting') && listed++ >= registryFailsAfter) throw new Error('registry down');
      yield tenant;
    }
  }
}

describe('TenantPersonalDataScope, schema isolation', function () {
  this.timeout(60_000);
  let pv: PvApp | undefined;

  beforeEach(async () => {
    registryFailsAfter = undefined;
    pv = await bootPv({ tenancy: { registry: 'FailingRegistry' }, register: (c) => c.register(FailingRegistry).as(TenantRegistry) });
  });
  afterEach(() => pv?.dispose());

  it('tells schema-mode models from row-mode and global ones', () => {
    const scope = DI.resolve(PersonalDataScope);
    expect([scope.placed(PvOrder), scope.placed(PvVisit), scope.placed(PvUser)]).to.deep.eq([true, false, false]);
  });

  it('visits active and suspended tenants, each inside its scope, and lists the provisioning and deleting ones as not visited', async () => {
    const scope = DI.resolve(PersonalDataScope);
    const visited: [string, string | undefined][] = [];
    const visit = await runAcrossTenants('test', () =>
      scope.eachTenant((t) => {
        visited.push([t, currentTenant()?.id]);
        return Promise.resolve();
      }),
    );
    expect(visited.sort()).to.deep.eq([
      ['acme', 'acme'],
      ['globex', 'globex'],
      ['initech', 'initech'],
    ]);
    expect(visit.failed).to.deep.eq([]);
    expect([...visit.notVisited].sort((a, b) => a.tenant.localeCompare(b.tenant))).to.deep.eq([
      { tenant: 'hooli', state: 'deleting' },
      { tenant: 'stark', state: 'provisioning' },
    ]);
  });

  it('keeps the failures so far when the registry fails mid-pass, and adds the registry', async () => {
    const scope = DI.resolve(PersonalDataScope);
    registryFailsAfter = 1;
    const boom = new Error('acme failed');
    const visit = await runAcrossTenants('test', () => scope.eachTenant(() => Promise.reject(boom)));
    expect(visit.failed.map((f) => f.tenant)).to.deep.eq([visit.failed[0].tenant, '(registry)']);
    expect(visit.failed[0].error).to.eq(boom);
    expect(String(visit.failed[1].error)).to.match(/registry down/);
  });

  it('runs a function inside one tenant', async () => {
    const scope = DI.resolve(PersonalDataScope);
    expect(await runAcrossTenants('test', () => scope.inTenant('acme', () => Promise.resolve(currentTenant()?.id)))).to.eq('acme');
  });
});
