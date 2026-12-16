import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import { QueryContext, QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { TenancyServices, currentTenant, runAcrossTenants, tenantScope } from '@spinajs/tenancy';
import type { TenantState } from '@spinajs/tenancy';
import { InvalidOperation } from '@spinajs/exceptions';

import { PrivacyConfigError, PrivacyListener, SubjectExportContributor, privacy } from '../src/index.js';
import type { PrivacyEvent, SubjectExport } from '../src/index.js';
import { PvAddress, PvBadge, PvInvoice, PvOrder, PvProfile, PvShipment } from './models/placed.js';
import { bootPv } from './support/placed.js';
import type { PvApp } from './support/placed.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const told: PrivacyEvent[] = [];
const scopes: string[] = [];
let failReadIn: string | undefined;

class Recording extends PrivacyListener {
  public on(event: PrivacyEvent): Promise<void> {
    told.push(event);
    return Promise.resolve();
  }
}

class ScopeProbe extends SubjectExportContributor {
  public readonly name = 'probe';
  public contribute(): Promise<unknown> {
    scopes.push(tenantScope()?.kind ?? 'none');
    return Promise.resolve(scopes.length);
  }
}

class FailsOrdersIn extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (failReadIn !== undefined && query instanceof SelectQueryBuilder && query.Model === PvOrder && currentTenant()?.id === failReadIn) throw new Error('connection lost');
  }
}

const export42 = (): Promise<SubjectExport> => runAcrossTenants('access request 15', () => privacy().export({ type: 'pv_users', id: 42 }));

describe('export across tenants under schema isolation', function () {
  this.timeout(60_000);
  let pv: PvApp | undefined;

  beforeEach(async () => {
    told.length = 0;
    scopes.length = 0;
    failReadIn = undefined;
    pv = await bootPv({
      register: (c) => {
        c.register(Recording).as(PrivacyListener);
        c.register(FailsOrdersIn).as(QueryMiddleware);
        c.register(ScopeProbe).as(SubjectExportContributor);
      },
    });
  });
  afterEach(() => pv?.dispose());

  it('has models with the global rows and each visited tenant its own rows', async () => {
    const found = await export42();
    expect(found.models.PvUser).to.deep.eq([{ Id: 42, Email: 'ann@example.com' }]);
    expect(found.models.PvNewsletter).to.deep.eq([{ Id: 20, UserId: 42, Topic: 'news' }]);
    expect(found.models.PvOrder).to.eq(undefined);
    expect(Object.keys(found.tenants ?? {}).sort()).to.deep.eq(['acme', 'globex', 'initech']);
    for (const tenant of ['acme', 'globex', 'initech']) {
      expect(found.tenants?.[tenant].PvOrder, tenant).to.deep.eq([{ Id: 1, UserId: 42, DeliveryAddress: `${tenant} street 1` }]);
      expect(found.tenants?.[tenant].PvVisit.map((v) => v.tenant_id)).to.deep.eq([tenant]);
      expect(found.tenants?.[tenant].PvUser).to.eq(undefined);
    }
    expect(told).to.deep.eq([{ type: 'exported', subject: 'pv_users:42', rows: 2 + 3 * 4 }]);
  });

  it('refuses a partial answer when one tenant fails, and tells no listener', async () => {
    failReadIn = 'globex';
    await expect(export42()).to.be.rejectedWith(InvalidOperation, /globex/);
    expect(told).to.deep.eq([]);
  });

  it('names the tenants it did not visit', async () => {
    expect([...((await export42()).notVisited ?? [])].sort((a, b) => a.tenant.localeCompare(b.tenant))).to.deep.eq([
      { tenant: 'hooli', state: 'deleting' },
      { tenant: 'stark', state: 'provisioning' },
    ]);
  });

  it('refuses when a tenant leaves the visited states during the pass', async () => {
    const { registry } = await DI.RootContainer.resolve(TenancyServices);
    const list = registry.list.bind(registry);
    let calls = 0;
    const base = pv!.base;
    registry.list = (filter?: { states?: TenantState[] }) => {
      const n = ++calls;
      return (async function* () {
        if (n === 2) await base.executeOnDb(`UPDATE tenants SET state = 'deleting' WHERE id = 'globex'`, [], QueryContext.Schema);
        yield* list(filter);
      })();
    };
    await expect(export42()).to.be.rejectedWith(InvalidOperation, /globex/);
    expect(told).to.deep.eq([]);
  });

  it('runs contributors once, across tenants', async () => {
    const found = await export42();
    expect(scopes).to.deep.eq(['all']);
    expect(found.extra).to.deep.eq({ probe: 1 });
  });

  it('has a global outward row in models only', async () => {
    await pv?.dispose();
    pv = await bootPv({ extra: [PvBadge, PvProfile] });
    await pv.base.executeOnDb(`INSERT INTO pv_badges VALUES (9, 'gold'); INSERT INTO pv_profiles VALUES (3, 42, 9, 'bio')`, [], QueryContext.Schema);
    const found = await export42();
    expect(found.models.PvBadge).to.deep.eq([{ Id: 9, Label: 'gold' }]);
    for (const tenant of ['acme', 'globex', 'initech']) expect(found.tenants?.[tenant].PvBadge, tenant).to.eq(undefined);
  });

  it('refuses outside any tenant scope', async () => {
    await expect(privacy().export({ type: 'pv_users', id: 42 })).to.be.rejectedWith(PrivacyConfigError, /pv_users:42 has rows in tenant models \(.*PvOrder.*\); export it across tenants/);
  });
});

describe('export across tenants: R1 and R2', function () {
  this.timeout(60_000);
  let pv: PvApp | undefined;

  afterEach(() => pv?.dispose());

  it('refuses a global model reached through a tenant row', async () => {
    pv = await bootPv({ extra: [PvInvoice] });
    await expect(export42()).to.be.rejectedWith(PrivacyConfigError, /PvInvoice\.OrderId of the global model PvInvoice names rows of the tenant model PvOrder.*to export pv_users:42 across tenants/);
  });

  it('refuses a global outward model that tenant rows reference (R2)', async () => {
    pv = await bootPv({ extra: [PvAddress, PvShipment] });
    await expect(export42()).to.be.rejectedWith(PrivacyConfigError, /PvAddress is a global model that rows of the tenant models PvShipment reference/);
  });
});
