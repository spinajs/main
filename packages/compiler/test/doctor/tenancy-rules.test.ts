import 'mocha';
import { expect } from 'chai';
import type { ModelEntry, ModelTenant } from '@spinajs/manifest';
import { tenantUniqueIndex } from '../../src/doctor/rules/tenancy.js';
import { fixture, src } from './fixture.js';
import { APP, column, ctx, manifest, messages, model, tenantModel } from './tenancy-fixture.js';

describe('doctor: TEN003 unique index without the tenant column', () => {
  const invoice = (tenant: ModelTenant, pkg = 'app'): ModelEntry =>
    tenantModel(
      'Invoice',
      tenant,
      {
        columns: [column('Id', { primary: true }), column('Number'), column('Code', { sql: { family: 'text', unique: true } }), column('tenant_id')],
        indexes: [{ columns: ['Number'], unique: true }, { columns: ['tenant_id', 'Number'], unique: true }, { columns: ['Id'], unique: true }, { columns: ['Number'], unique: false }],
      },
      pkg,
    );
  const leaves = (columns: string, tenantColumn = 'tenant_id'): string =>
    `Unique index (${columns}) of tenant model Invoice does not include its tenant column ${tenantColumn}: two tenants cannot hold the same value. Add ${tenantColumn} to the index`;

  it('reports a unique index and a unique column without the tenant column; not the primary key, a plain index or one that has it', () => {
    expect(messages(tenantUniqueIndex.run(manifest([invoice({})]), ctx()))).to.deep.equal([leaves('Number'), leaves('Code')]);
  });

  it('takes the column the model states, else tenancy.orm.column of the configuration', () => {
    expect(messages(tenantUniqueIndex.run(manifest([invoice({ column: 'Number' })]), ctx()))).to.deep.equal([leaves('Code', 'Number')]);
    const configured = ctx({ config: { tenancy: { orm: { column: 'Code' } } } });
    expect(messages(tenantUniqueIndex.run(manifest([invoice({})]), configured))).to.deep.equal([leaves('Number', 'Code'), leaves('tenant_id, Number', 'Code')]);
  });

  it('skips a schema-mode model, stated or by tenancy.orm.isolation, and a model with no tenant column', () => {
    expect(tenantUniqueIndex.run(manifest([invoice({ isolation: 'schema' })]), ctx())).to.deep.equal([]);
    expect(tenantUniqueIndex.run(manifest([invoice({})]), ctx({ config: { tenancy: { orm: { isolation: 'schema' } } } }))).to.deep.equal([]);
    expect(tenantUniqueIndex.run(manifest([invoice({ column: false })]), ctx())).to.deep.equal([]);
  });

  it('leaves out a tenant model of a dependency that the app does not register, and honours an ignore comment above the class', () => {
    expect(tenantUniqueIndex.run(manifest([invoice({}, '@x/lib')]), ctx())).to.deep.equal([]);
    const ignored = manifest([invoice({})], { ignores: [{ code: 'TEN003', reason: 'invoice numbers are global', source: src('src/Invoice.ts', 4) }] });
    expect(tenantUniqueIndex.run(ignored, ctx())).to.deep.equal([]);
    // A dependency's model the app registers is reported at the registration, where the app can ignore it.
    const registered = { models: [{ model: '@x/lib:Invoice', tenant: {}, source: src('src/tenants.ts', 8) }] };
    expect(tenantUniqueIndex.run(manifest([invoice({}, '@x/lib')], registered), ctx()).map((d) => d.source)).to.deep.equal([src('src/tenants.ts', 8), src('src/tenants.ts', 8)]);
    const byDesign = [{ code: 'TEN003', reason: 'tokens are global ids', source: src('src/tenants.ts', 7) }];
    expect(tenantUniqueIndex.run(manifest([invoice({}, '@x/lib')], { ...registered, ignores: byDesign }), ctx())).to.deep.equal([]);
  });

  it('reports nothing without a tenancy section', () => {
    expect(tenantUniqueIndex.run(fixture({ app: APP, models: [model('Invoice')] }), ctx())).to.deep.equal([]);
  });
});
