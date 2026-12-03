import 'mocha';
import { expect } from 'chai';
import type { ModelEntry, ModelTenant, TenancyEntryPoint } from '@spinajs/manifest';
import { tenancyEscapeWithoutReason, tenancyUndeclared, tenantUniqueIndex } from '../../src/doctor/rules/tenancy.js';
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

describe('doctor: TEN004 an entry point that declares no tenancy', () => {
  const entry = (kind: TenancyEntryPoint['kind'], id: string, over: Partial<TenancyEntryPoint> = {}): TenancyEntryPoint => ({ kind, id, tenancy: 'none', source: src('src/entries.ts', 10), ...over });
  const entries = [
    entry('route', 'GET /a'),
    entry('route', 'GET /b', { tenancy: 'required', declared: 'TenantRoute' }),
    entry('route', 'GET /c', { tenancy: 'required' }),
    entry('route', 'GET /d', { declared: 'NoTenant' }),
    entry('schedule', 'close-day'),
    entry('queue-handler', 'job:Send'),
    entry('queue-handler', 'event:Paid'),
    entry('socket-command', 'chat.send'),
    entry('cli', 'billing:sync'),
    { ...entry('route', 'GET /dep'), source: src('src/x.ts', 1, '@x/lib') },
  ];

  it('reports the routes, schedules and jobs of the app that declare nothing and are not required by the global mount', () => {
    expect(messages(tenancyUndeclared.run(manifest([tenantModel('Invoice', {})], { entryPoints: entries }), ctx()))).to.deep.equal([
      'route GET /a declares no tenancy while the app has tenant models, so it runs with no tenant scope: declare it with @TenantRoute(), @NoTenant() or @AllTenants(reason)',
      "schedule close-day declares no tenancy while the app has tenant models, so it runs with no tenant scope: declare it with tenancy: 'each' or tenancy: 'none' in @Schedule",
      "queue handler job:Send declares no tenancy while the app has tenant models, so it runs with no tenant scope: declare it with tenancy: 'carry', 'required' or 'none' in @Job",
    ]);
  });

  it('reports nothing while the app has no tenant model', () => {
    expect(tenancyUndeclared.run(manifest([model('Note')], { entryPoints: entries }), ctx())).to.deep.equal([]);
  });
});

describe('doctor: TEN005 an escape without a literal reason', () => {
  const at = (line: number, pkg = 'app') => src('src/escapes.ts', line, pkg);

  it('reports an acrossTenants, a runAcrossTenants and an @AllTenants of the app whose reason is no literal', () => {
    const m = manifest([tenantModel('Invoice', {})], {
      escapes: [
        { kind: 'acrossTenants', model: 'Invoice', source: at(3) },
        { kind: 'runAcrossTenants', reason: 'usage rollup', source: at(5) },
        { kind: 'runAcrossTenants', source: at(7) },
        { kind: 'runAcrossTenants', source: at(9, '@x/lib') },
      ],
      entryPoints: [
        { kind: 'route', id: 'POST /r', tenancy: 'all', declared: 'AllTenants', source: at(11) },
        { kind: 'route', id: 'POST /s', tenancy: 'all', declared: 'AllTenants', reason: 'monthly report', source: at(13) },
      ],
      ignores: [{ code: 'TEN005', reason: 'the reason comes from the job', source: at(6) }],
    });
    expect(messages(tenancyEscapeWithoutReason.run(m, ctx()))).to.deep.equal([
      '.acrossTenants(reason) has no literal reason: the manifest cannot show why it leaves the tenant scope. Pass a string literal',
      'route POST /r: @AllTenants(reason) has no literal reason: the manifest cannot show why it runs across tenants. Pass a string literal',
    ]);
  });
});
