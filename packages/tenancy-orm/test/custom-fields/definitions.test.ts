import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { CustomFieldDefinition, CustomFieldDefinitions, CustomFieldModels } from '@spinajs/custom-fields';
import { InvalidOperation } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import { TenantRequired } from '@spinajs/tenancy';
import type { TestApp } from '@spinajs/testing';
import { tenantIsolation } from '@spinajs/testing-orm/tenancy';

import '../../src/custom-fields/index.js';
import { TenantModels } from '../../src/index.js';
import { bootApp } from '../support/app.js';
import { everywhere, inTenant } from '../support/scope.js';
import { TcCustomer, TcCustomerMeta, TcPerson, TcPersonMeta } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const TENANTS = ['t1', 't2'];

const color = (tenant: string) => ({ key: 'color', type: 'string' as const, labels: { en: `Color of ${tenant}` } });

const customerValues = async (): Promise<string[]> => (await everywhere(() => TcCustomerMeta.query())).map((row) => `${row.tenant_id} ${row.Key} ${row.Value}`);
const personValues = async (): Promise<string[]> => (await everywhere(() => TcPersonMeta.query())).map((row) => `${row.tenant_id} ${row.Key} ${row.Value}`);

async function clear(): Promise<void> {
  await everywhere(async () => {
    for (const model of [CustomFieldDefinition, TcCustomerMeta, TcPersonMeta, TcCustomer]) await model.destroy().where('Id', '>', 0);
  });
  await TcPerson.destroy().where('Id', '>', 0);
}

describe('custom fields inside tenants', function () {
  this.timeout(60_000);
  let app: TestApp;
  let definitions: CustomFieldDefinitions;

  before(async () => {
    app = await bootApp();
    definitions = await app.resolve(CustomFieldDefinitions);
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await clear();
    const person = new TcPerson({ Name: 'ann' });
    await inTenant('t1', () => person.insert());
    for (const tenant of TENANTS) {
      await inTenant(tenant, async () => {
        for (const entity of ['tc_customers', 'tc_people']) await definitions.define(entity, color(tenant));
        const customer = new TcCustomer({});
        await customer.insert();
        for (const owner of [customer, await TcPerson.getOrFail(person.Id)]) {
          owner.Metadata['cf:color'] = `of ${tenant}`;
          await owner.Metadata.update();
        }
      });
    }
  });

  it('lets each tenant define the same key and shows it its own definition only', async () => {
    for (const tenant of TENANTS) {
      const { fields } = await inTenant(tenant, () => definitions.of('tc_customers'));
      expect(fields.map((f) => f.Labels)).to.deep.eq([{ en: `Color of ${tenant}` }]);
    }
  });

  it('renames a field and its values in one tenant', async () => {
    await inTenant('t1', () => definitions.change('tc_customers', 'color', { key: 'shade' }));

    expect(await customerValues()).to.have.members(['t1 cf:shade of t1', 't2 cf:color of t2']);
  });

  it('removes a field and its values in one tenant', async () => {
    await inTenant('t1', () => definitions.remove('tc_customers', 'color'));

    expect(await customerValues()).to.deep.eq(['t2 cf:color of t2']);
    const { fields } = await inTenant('t2', () => definitions.of('tc_customers'));
    expect(fields.map((f) => f.Key)).to.deep.eq(['color']);
  });

  it('keeps the values of the other tenant when the tenants share the model', async () => {
    await inTenant('t1', () => definitions.change('tc_people', 'color', { key: 'shade' }));
    expect(await personValues()).to.have.members(['t1 cf:shade of t1', 't2 cf:color of t2']);

    await inTenant('t1', () => definitions.remove('tc_people', 'shade'));
    expect(await personValues()).to.deep.eq(['t2 cf:color of t2']);
  });

  it('needs a tenant scope', async () => {
    await expect(definitions.of('tc_customers')).to.be.rejectedWith(TenantRequired);
  });

  it('belong to the tenant of the scope, and to nobody without one', async () => {
    const scope = () => Promise.resolve(app.container.resolve(CustomFieldModels).definitionsScope());

    expect(await inTenant('t1', scope)).to.deep.eq({ type: 'tenant', id: 't1' });
    expect(await everywhere(scope)).to.eq(undefined);
    expect(await scope()).to.eq(undefined);
  });

  it('no statement in one tenant reads or changes a definition of another', async () => {
    const models = app.container
      .resolve(TenantModels)
      .all()
      .filter((entry) => entry.model === CustomFieldDefinition);
    const report = await tenantIsolation({
      orm: await app.resolve(Orm),
      tenants: ['t1', 't2'],
      models,
      // The types differ, because an update needs a value that the other tenant does not have.
      rows: async (tenant, size) => {
        for (let i = 0; i < size; i++) await definitions.define('tc_customers', { ...color(tenant), key: `color_${i}`, type: tenant === 't1' ? 'string' : 'text' });
      },
      // Fixed, so that every run reaches the kinds checked below.
      seed: 1,
    });

    expect([...report.ran.keys()]).to.include.members(['select-in', 'update', 'delete']);
    expect(['upsert', 'update-tenant', 'model-less-update-tenant']).to.include.members([...report.refused.keys()]);
  });
});

describe('custom fields of a model whose metadata is shared by the tenants', function () {
  this.timeout(30_000);
  let app: TestApp;
  let definitions: CustomFieldDefinitions;

  before(async () => {
    app = await bootApp(undefined, (models) => models.declare(TcPersonMeta, false));
    definitions = await app.resolve(CustomFieldDefinitions);
  });

  after(async () => {
    await app?.dispose();
  });

  it('are refused before a write reaches the values of another tenant', async () => {
    const message = 'custom fields of TcPerson: its metadata model TcPersonMeta is not a tenant model';
    const writes: Array<() => Promise<unknown>> = [
      () => definitions.define('tc_people', color('t1')),
      () => definitions.change('tc_people', 'color', { key: 'shade' }),
      () => definitions.remove('tc_people', 'color'),
    ];
    for (const write of writes) await expect(inTenant('t1', write)).to.be.rejectedWith(InvalidOperation, message);
  });
});
