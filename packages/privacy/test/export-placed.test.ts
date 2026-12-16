import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { currentTenant, runAcrossTenants } from '@spinajs/tenancy';
import { InvalidOperation } from '@spinajs/exceptions';

import { PrivacyConfigError, PrivacyListener, privacy } from '../src/index.js';
import type { PrivacyEvent, SubjectExport } from '../src/index.js';
import { PvInvoice, PvOrder } from './models/placed.js';
import { bootPv } from './support/placed.js';
import type { PvApp } from './support/placed.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const told: PrivacyEvent[] = [];
let failReadIn: string | undefined;

class Recording extends PrivacyListener {
  public on(event: PrivacyEvent): Promise<void> {
    told.push(event);
    return Promise.resolve();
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
    failReadIn = undefined;
    pv = await bootPv({
      register: (c) => {
        c.register(Recording).as(PrivacyListener);
        c.register(FailsOrdersIn).as(QueryMiddleware);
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
    expect((await export42()).notVisited).to.deep.eq([{ tenant: 'hooli', state: 'deleting' }]);
  });

  it('refuses outside any tenant scope', async () => {
    await expect(privacy().export({ type: 'pv_users', id: 42 })).to.be.rejectedWith(PrivacyConfigError, /pv_users:42 has rows in tenant models \(.*PvOrder.*\); export it across tenants/);
  });
});

describe('export across tenants: R1', function () {
  this.timeout(60_000);
  let pv: PvApp | undefined;

  afterEach(() => pv?.dispose());

  it('refuses a global model reached through a tenant row', async () => {
    pv = await bootPv({ extra: [PvInvoice] });
    await expect(export42()).to.be.rejectedWith(PrivacyConfigError, /PvInvoice\.OrderId of the global model PvInvoice names rows of the tenant model PvOrder.*to export pv_users:42 across tenants/);
  });
});
