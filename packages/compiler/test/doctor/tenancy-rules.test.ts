import 'mocha';
import { expect } from 'chai';
import type { EntryTenancy, ModelEntry, ModelTenant, SqlDialectEntry, TenancyEntryPoint, TenancyReach, TenancySection } from '@spinajs/manifest';
import { acrossTenantsOnSchemaModel, globalTenantMountOptions, rlsWithoutPostgres, schemaModeAccessResource, schemaModeDialect, tenancyEscapeWithoutReason, tenancyMarkWritten, tenancyUndeclared, tenantUniqueIndex } from '../../src/doctor/rules/tenancy.js';
import { flowTenantEscape, flowUnscopedTenantQuery } from '../../src/doctor/rules/tenancy-reaches.js';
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

  it('takes tenancy.orm.column the build recorded when there is no --config', () => {
    const recorded = manifest([invoice({})], {}, { tenancyDefaults: { column: 'Code' } });
    expect(messages(tenantUniqueIndex.run(recorded, ctx()))).to.deep.equal([leaves('Number', 'Code'), leaves('tenant_id, Number', 'Code')]);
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

  it('is not silenced by an ignore comment below the finding or two lines above it', () => {
    const at = (line: number) => [{ code: 'TEN003', reason: 'r', source: src('src/Invoice.ts', line) }];
    expect(tenantUniqueIndex.run(manifest([invoice({})], { ignores: at(6) }), ctx())).to.have.length(2);
    expect(tenantUniqueIndex.run(manifest([invoice({})], { ignores: at(3) }), ctx())).to.have.length(2);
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

  it('says why a route has no tenancy the manifest can show under a TenantMiddleware mounted with options', () => {
    const optioned = manifest([tenantModel('Invoice', {})], { entryPoints: entries }, { globalRouteMiddlewares: [{ type: 'TenantMiddleware', withOptions: true }] });
    expect(messages(tenancyUndeclared.run(optioned, ctx()))).to.deep.equal([
      "route GET /a declares no tenancy while the app has tenant models, and TenantMiddleware in http.routes.middlewares has options the build does not record, so the manifest cannot show its tenant scope: declare it with @TenantRoute(), @NoTenant() or @AllTenants(reason), or, if the options are [{ tenancy: 'required' }], delete them: required is the constructor default, so the run time does not change",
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

describe('doctor: TEN006 and TEN007 schema mode', () => {
  const profile = (name: string): SqlDialectEntry => ({
    drivers: [`orm-driver-${name}`],
    profile: { name, grammar: 'PostgresQL', placeholders: 'dollar', families: {}, count: 'string', sum: {}, avg: {}, predicates: 'boolean' },
    source: src('src/dialect.ts', 1, `@spinajs/orm-${name}`),
  });
  const installed = { sqlDialects: [profile('mysql'), profile('postgresql'), profile('pglite')] };
  const dialects = { default: 'mysql', reports: 'postgresql', local: 'pglite', shared: 'pglite' };
  const models = [
    tenantModel('Vault', { isolation: 'schema' }),
    tenantModel('Ledger', { isolation: 'schema' }, { connection: 'reports' }),
    tenantModel('Note', { isolation: 'schema' }, { connection: 'local' }),
    tenantModel('Memo', { isolation: 'schema' }, { connection: 'shared' }),
    tenantModel('Invoice', {}),
    tenantModel('Draft', {}, { connection: 'unknown' }),
  ];
  const connections = { db: { Connections: [{ Name: 'local', Driver: 'orm-driver-pglite', Options: {} }, { Name: 'shared', Driver: 'orm-driver-pglite', Options: { Shared: 'app' } }] } };

  it('TEN006: a schema-mode model on a connection that is not PostgreSQL or PGlite', () => {
    const found = schemaModeDialect.run(manifest(models, {}, installed), ctx({ sqlDialects: dialects }));
    expect(found.map((d) => [d.severity, d.message])).to.deep.equal([['error', 'Vault: schema isolation needs PostgreSQL or PGlite, and connection default uses mysql']]);
  });

  it('TEN006 with --config: a PGlite connection without Options.Shared, and a model in schema mode by tenancy.orm.isolation', () => {
    const configured = ctx({ sqlDialects: dialects, config: { ...connections, tenancy: { orm: { isolation: 'schema' } } } });
    expect(messages(schemaModeDialect.run(manifest(models, {}, installed), configured))).to.deep.equal([
      'Vault: schema isolation needs PostgreSQL or PGlite, and connection default uses mysql',
      'Note: schema isolation on PGlite needs Options.Shared on connection local: an instance of its own cannot be opened a second time',
      'Invoice: schema isolation needs PostgreSQL or PGlite, and connection default uses mysql',
    ]);
  });

  it('TEN006 without --config: a model in schema mode by the tenancy.orm.isolation the build recorded', () => {
    const recorded = manifest(models, {}, { ...installed, tenancyDefaults: { isolation: 'schema' } });
    expect(messages(schemaModeDialect.run(recorded, ctx({ sqlDialects: dialects })))).to.deep.equal([
      'Vault: schema isolation needs PostgreSQL or PGlite, and connection default uses mysql',
      'Invoice: schema isolation needs PostgreSQL or PGlite, and connection default uses mysql',
    ]);
  });

  it('TEN007:.acrossTenants() on a schema-mode model, not on a row-mode one or on a builder of no known model', () => {
    const at = (line: number) => src('src/escapes.ts', line);
    const escapes = [
      { kind: 'acrossTenants' as const, reason: 'r', model: 'Vault', source: at(3) },
      { kind: 'acrossTenants' as const, reason: 'r', model: 'Invoice', source: at(4) },
      { kind: 'acrossTenants' as const, reason: 'r', source: at(5) },
      { kind: 'runAcrossTenants' as const, reason: 'r', source: at(6) },
    ];
    expect(acrossTenantsOnSchemaModel.run(manifest(models, { escapes }, installed), ctx()).map((d) => [d.severity, d.message])).to.deep.equal([
      ['error', '.acrossTenants() on Vault: a schema-mode tenant model has no rows of other tenants in its schema, so the call throws. Run the query inside forEachTenant() instead'],
    ]);
  });
});

describe('doctor: TEN009 TenantMiddleware mounted with options', () => {
  const unrecorded = "which the build does not record: every route that declares nothing, a dependency's included, has no tenancy in the manifest, and TEN004 reports the app's own";
  const flaggedManifest = manifest([], {}, { globalRouteMiddlewares: [{ type: 'RequestId', withOptions: true }, { type: 'TenantMiddleware' }, { type: 'TenantMiddleware', withOptions: true }] });

  it('reports, with --config, every mount with options of the configuration, required included and with its remedy; not one without options, another middleware, or the manifest flag again', () => {
    const middlewares = ['RequestId', 'TenantMiddleware', { service: 'TenantMiddleware', options: [{ tenancy: 'none' }] }, { service: 'TenantMiddleware', options: [{ tenancy: 'required' }] }, { service: 'Audit', options: [{ tenancy: 'none' }] }, { service: 'TenantMiddleware', options: [] }];
    expect(messages(globalTenantMountOptions.run(flaggedManifest, ctx({ config: { http: { routes: { middlewares } } } })))).to.deep.equal([
      `http.routes.middlewares[2] mounts TenantMiddleware with options (tenancy "none"), ${unrecorded}. Mount it without options and declare the routes with @TenantRoute(), @NoTenant() or @AllTenants(reason)`,
      `http.routes.middlewares[3] mounts TenantMiddleware with options (tenancy "required"), ${unrecorded}. Delete the options: tenancy required is the constructor default, so the run time does not change`,
    ]);
  });

  it('reports, without --config, each TenantMiddleware entry the manifest flags withOptions, once', () => {
    expect(messages(globalTenantMountOptions.run(flaggedManifest, ctx()))).to.deep.equal([
      `TenantMiddleware in http.routes.middlewares has options (globalRouteMiddlewares[2] of the manifest), ${unrecorded}; this mount may leave the tenant scope. Mount it without options or declare the routes; if the options are [{ tenancy: 'required' }], delete them: required is the constructor default, so the run time does not change. spinajs doctor --config names the tenancy they declare`,
    ]);
    expect(globalTenantMountOptions.run(manifest([]), ctx())).to.deep.equal([]);
  });
});

describe('doctor: TEN008 a hand-written across-tenants mark', () => {
  const m = manifest([tenantModel('Invoice', {})], { escapes: [{ kind: 'mark', source: src('src/marks.ts', 3) }, { kind: 'mark', source: src('lib/x.ts', 7, '@x/lib') }] });

  it('reports a mark in every package', () => {
    const found = tenancyMarkWritten.run(m, ctx());
    expect(found.map((d) => [d.severity, d.source?.package])).to.deep.equal([['warning', 'app'], ['warning', '@x/lib']]);
    expect(found[0].message).to.equal('Uses the across-tenants mark of @spinajs/tenancy-orm by hand: a statement marked this way runs over the rows of every tenant with no reason the manifest can show. Call .acrossTenants(reason) instead');
  });

  it('honours an ignore comment above the mark', () => {
    const ignores = [{ code: 'TEN008', reason: 'migration helper', source: src('src/marks.ts', 2) }];
    expect(tenancyMarkWritten.run(manifest([tenantModel('Invoice', {})], { escapes: [{ kind: 'mark', source: src('src/marks.ts', 3) }], ignores }), ctx())).to.deep.equal([]);
  });

  it('leaves a mark out of TEN005, which is about the declared escapes', () => {
    expect(tenancyEscapeWithoutReason.run(m, ctx())).to.deep.equal([]);
  });
});

describe('doctor: TEN010 and TEN011 what an entry point reaches', () => {
  const route = (id: string, tenancy: EntryTenancy, over: Partial<TenancyEntryPoint> = {}): TenancyEntryPoint => ({ kind: 'route', id, tenancy, source: src('src/controllers.ts', 3), ...over });
  const open = route('GET /open', 'none');
  const other = route('GET /other', 'none');
  const scoped = route('GET /scoped', 'required', { declared: 'TenantRoute' });
  const closeDay: TenancyEntryPoint = { kind: 'schedule', id: 'close-day', tenancy: 'each', declared: 'each', source: src('src/tasks.ts', 3) };
  const cli: TenancyEntryPoint = { kind: 'cli', id: 'billing:sync', tenancy: 'none', source: src('src/tasks.ts', 9) };
  const dep = route('GET /dep', 'none', { source: src('lib/c.js', 1, '@x/lib') });
  const reach = (kind: TenancyReach['kind'], entry: TenancyEntryPoint, line: number, over: Partial<TenancyReach> = {}): TenancyReach => ({
    kind,
    entry: { kind: entry.kind, id: entry.id },
    ...(kind === 'query' ? { model: 'Invoice' } : {}),
    path: `C.${entry.id} -> S.s (injected)`,
    source: src('src/services.ts', line),
    ...over,
  });
  const reaches = [
    reach('query', open, 10),
    reach('query', other, 10),
    reach('query', scoped, 12),
    reach('query', open, 14, { model: 'Country' }),
    reach('query', cli, 16),
    reach('query', dep, 18, { source: src('lib/s.js', 18, '@x/lib') }),
    reach('escape', scoped, 20),
    reach('escape', closeDay, 22),
    reach('escape', open, 24),
    reach('escape', cli, 26),
  ];
  const tenancy = (over: Partial<TenancySection> = {}) => manifest([tenantModel('Invoice', {}), model('Country')], { entryPoints: [open, other, scoped, closeDay, cli, dep], reaches, ...over });

  it('TEN010: a query on a tenant model that an entry point with no tenant scope reaches, once per site; not from a CLI command', () => {
    expect(messages(flowUnscopedTenantQuery.run(tenancy(), ctx()))).to.deep.equal([
      'route GET /open runs with no tenant scope and reaches a query on tenant model Invoice, which throws TenantRequired; path: C.GET /open -> S.s (injected), and 1 more entry point',
    ]);
  });

  it('TEN011: an escape that an entry point running in one tenant reaches; not from a CLI command', () => {
    expect(messages(flowTenantEscape.run(tenancy(), ctx()))).to.deep.equal([
      'route GET /scoped runs in one tenant and reaches a call that leaves its scope across tenants; path: C.GET /scoped -> S.s (injected)',
      'schedule close-day runs in one tenant and reaches a call that leaves its scope across tenants; path: C.close-day -> S.s (injected)',
    ]);
  });

  it('judges no entry point in a scope: an each schedule or an @AllTenants route for TEN010, an @AllTenants route for TEN011', () => {
    const all = route('GET /all', 'all', { declared: 'AllTenants', reason: 'back office' });
    const inScope = manifest([tenantModel('Invoice', {})], { entryPoints: [closeDay, all], reaches: [reach('query', closeDay, 30), reach('query', all, 32), reach('escape', all, 34)] });
    expect(flowUnscopedTenantQuery.run(inScope, ctx())).to.deep.equal([]);
    expect(flowTenantEscape.run(inScope, ctx())).to.deep.equal([]);
  });

  it('honours an ignore comment above the site', () => {
    const ignores = [{ code: 'TEN010', reason: 'the job enters the tenant itself', source: src('src/services.ts', 9) }];
    expect(flowUnscopedTenantQuery.run(tenancy({ ignores }), ctx())).to.deep.equal([]);
  });
});

describe('doctor: TEN013 a schema-mode tenant model that is an access resource', () => {
  const models = [
    tenantModel('Vault', { isolation: 'schema' }, { accessResource: 'vault' }),
    tenantModel('Ledger', { isolation: 'schema' }),
    tenantModel('Invoice', {}, { accessResource: 'invoice' }),
    model('Country', { accessResource: 'country' }),
    tenantModel('Lib', { isolation: 'schema' }, { accessResource: 'lib' }, '@x/lib'),
  ];
  const refusal = (name: string, type: string): string =>
    `${name} is a schema-mode tenant model and an @AccessResource('${type}'); authz keeps one ancestor table for every tenant and cannot tell its rows from another tenant's rows with the same id. Keep it in row mode`;

  it('reports one of any package as an error, from the manifest alone, so with and without the tenancy authz bridge', () => {
    expect(schemaModeAccessResource.run(manifest(models), ctx()).map((d) => [d.severity, d.message, d.source?.package])).to.deep.equal([
      ['error', refusal('Vault', 'vault'), 'app'],
      ['error', refusal('Lib', 'lib'), '@x/lib'],
    ]);
  });

  it('takes the isolation from tenancy.orm.isolation where the model states none (--config)', () => {
    const configured = ctx({ config: { tenancy: { orm: { isolation: 'schema' } } } });
    expect(messages(schemaModeAccessResource.run(manifest(models), configured))).to.deep.equal([refusal('Vault', 'vault'), refusal('Invoice', 'invoice'), refusal('Lib', 'lib')]);
  });

  it('takes tenancy.orm.isolation the build recorded when there is no --config; the configuration of --config wins', () => {
    const recorded = manifest(models, {}, { tenancyDefaults: { isolation: 'schema' } });
    expect(messages(schemaModeAccessResource.run(recorded, ctx()))).to.deep.equal([refusal('Vault', 'vault'), refusal('Invoice', 'invoice'), refusal('Lib', 'lib')]);
    expect(messages(schemaModeAccessResource.run(recorded, ctx({ config: { tenancy: { orm: {} } } })))).to.deep.equal([refusal('Vault', 'vault'), refusal('Lib', 'lib')]);
  });
});

describe('doctor: TEN014 rls on a connection that is not PostgreSQL', () => {
  const profile = (name: string): SqlDialectEntry => ({
    drivers: [`orm-driver-${name}`],
    profile: { name, grammar: 'PostgresQL', placeholders: 'dollar', families: {}, count: 'string', sum: {}, avg: {}, predicates: 'boolean' },
    source: src('src/dialect.ts', 1, `@spinajs/orm-${name}`),
  });
  const installed = { sqlDialects: [profile('mysql'), profile('postgresql'), profile('sqlite')] };
  const dialects = { default: 'mysql', reports: 'postgresql', local: 'sqlite' };
  const models = [
    tenantModel('Invoice', { rls: true }),
    tenantModel('Payment', { rls: true }, { connection: 'reports' }),
    tenantModel('Note', { rls: true }, { connection: 'local' }),
    tenantModel('Draft', {}),
    tenantModel('Vault', { isolation: 'schema', rls: true }),
    tenantModel('Plain', { rls: true, column: false }),
    tenantModel('Lost', { rls: true }, { connection: 'unknown' }),
    // A dependency's model is judged by the rls it states itself, not by the app's tenancy.orm.rls.
    tenantModel('Ledger', { rls: true }, {}, '@x/lib'),
    tenantModel('Lib', {}, {}, '@x/lib'),
  ];
  const refused = (table: string, connection: string, dialect: string): string =>
    `${table} is on connection ${connection}, which is not PostgreSQL; row level security needs PostgreSQL or PGlite, set rls: false on its model (tenant:rls refuses it; on ${dialect} the flag only keeps a transaction in the scope of its first statement)`;

  it('reports a row-mode model with rls on another dialect; not on PostgreSQL, not without rls, not in schema mode, without a column or on an unknown connection', () => {
    expect(rlsWithoutPostgres.run(manifest(models, {}, installed), ctx({ sqlDialects: dialects })).map((d) => [d.severity, d.message])).to.deep.equal([
      ['warning', refused('invoices', 'default', 'mysql')],
      ['warning', refused('notes', 'local', 'sqlite')],
      ['warning', refused('ledgers', 'default', 'mysql')],
    ]);
  });

  it('reports a model of another package the app registers at the registration, where an ignore comment can go', () => {
    const lib = tenantModel('Lib', {}, {}, '@x/lib');
    const registered = { models: [{ model: lib.id, tenant: {}, source: src('src/register.ts', 4) }] };
    const configured = ctx({ sqlDialects: dialects, config: { tenancy: { orm: { rls: true } } } });
    expect(rlsWithoutPostgres.run(manifest([lib], registered, installed), configured).map((d) => [d.message, d.source])).to.deep.equal([[refused('libs', 'default', 'mysql'), src('src/register.ts', 4)]]);
    const ignores = [{ code: 'TEN014', reason: 'rls for its transaction rule', source: src('src/register.ts', 3) }];
    expect(rlsWithoutPostgres.run(manifest([lib], { ...registered, ignores }, installed), configured)).to.deep.equal([]);
  });

  it('takes rls from tenancy.orm.rls where the model states none (--config), for the models of the app only', () => {
    const configured = ctx({ sqlDialects: dialects, config: { tenancy: { orm: { rls: true } } } });
    expect(messages(rlsWithoutPostgres.run(manifest(models, {}, installed), configured))).to.deep.equal([
      refused('invoices', 'default', 'mysql'),
      refused('notes', 'local', 'sqlite'),
      refused('drafts', 'default', 'mysql'),
      refused('ledgers', 'default', 'mysql'),
    ]);
  });

  it('takes tenancy.orm.rls the build recorded when there is no --config', () => {
    const recorded = manifest(models, {}, { ...installed, tenancyDefaults: { rls: true } });
    expect(messages(rlsWithoutPostgres.run(recorded, ctx({ sqlDialects: dialects })))).to.deep.equal([
      refused('invoices', 'default', 'mysql'),
      refused('notes', 'local', 'sqlite'),
      refused('drafts', 'default', 'mysql'),
      refused('ledgers', 'default', 'mysql'),
    ]);
  });
});

describe('doctor: TEN006, TEN007, TEN013 and TEN014 honour an ignore comment of their code on the line above the finding', () => {
  const installed = {
    sqlDialects: [{ drivers: ['orm-driver-mysql'], profile: { name: 'mysql', grammar: 'MySQL', placeholders: 'question', families: {}, count: 'string', sum: {}, avg: {}, predicates: 'boolean' }, source: src('src/dialect.ts', 1, '@spinajs/orm-mysql') }] satisfies SqlDialectEntry[],
  };
  const vault = tenantModel('Vault', { isolation: 'schema' }, { accessResource: 'vault' });
  const note = tenantModel('Note', { rls: true });
  const escapes = [{ kind: 'acrossTenants' as const, reason: 'r', model: 'Vault', source: src('src/escapes.ts', 3) }];
  const cases = [
    { rule: schemaModeDialect, models: [vault], above: src('src/Vault.ts', 4) },
    { rule: acrossTenantsOnSchemaModel, models: [vault], above: src('src/escapes.ts', 2) },
    { rule: schemaModeAccessResource, models: [vault], above: src('src/Vault.ts', 4) },
    { rule: rlsWithoutPostgres, models: [note], above: src('src/Note.ts', 4) },
  ];

  for (const { rule, models, above } of cases) {
    it(rule.code, () => {
      const at = ctx({ sqlDialects: { default: 'mysql' } });
      expect(rule.run(manifest(models, { escapes }, installed), at)).to.have.length(1);
      const ignores = [{ code: rule.code, reason: 'known', source: above }];
      expect(rule.run(manifest(models, { escapes, ignores }, installed), at)).to.deep.equal([]);
    });
  }
});

describe('doctor: TEN rules and spinajs.doctor.ownPackages', () => {
  const lib = (file: string, line: number) => src(file, line, '@x/lib');
  const listed = ctx({ ownPackages: ['@x/*'] });
  const other = ctx({ ownPackages: ['@y/*'] });
  const libInvoice = (tenant: ModelTenant): ModelEntry => tenantModel('Invoice', tenant, { columns: [column('Id', { primary: true }), column('Number'), column('tenant_id')], indexes: [{ columns: ['Number'], unique: true }] }, '@x/lib');

  it('TEN003 and TEN014 judge a tenant model of a listed package as the app judges its own, at the model', () => {
    const m = manifest([libInvoice({})]);
    expect(tenantUniqueIndex.run(m, ctx())).to.deep.equal([]);
    expect(tenantUniqueIndex.run(m, other)).to.deep.equal([]);
    expect(tenantUniqueIndex.run(m, listed).map((d) => d.source?.package)).to.deep.equal(['@x/lib']);
    const installed = { sqlDialects: [{ drivers: ['orm-driver-mysql'], profile: { name: 'mysql', grammar: 'PostgresQL', placeholders: 'dollar', families: {}, count: 'string', sum: {}, avg: {}, predicates: 'boolean' }, source: src('src/dialect.ts', 1, '@spinajs/orm-mysql') } as SqlDialectEntry] };
    const rls = (over: Partial<Parameters<typeof ctx>[0]>) => ctx({ sqlDialects: { default: 'mysql' }, config: { tenancy: { orm: { rls: true } } }, ...over });
    const lm = manifest([libInvoice({})], {}, installed);
    expect(rlsWithoutPostgres.run(lm, rls({}))).to.deep.equal([]);
    expect(rlsWithoutPostgres.run(lm, rls({ ownPackages: ['@x/*'] })).map((d) => d.source?.package)).to.deep.equal(['@x/lib']);
  });

  it('TEN004 and TEN005 report the entry points and escapes of a listed package', () => {
    const route: TenancyEntryPoint = { kind: 'route', id: 'GET /lib', tenancy: 'none', source: lib('src/LibController.ts', 3) };
    const all: TenancyEntryPoint = { kind: 'route', id: 'POST /all', tenancy: 'all', declared: 'AllTenants', source: lib('src/LibController.ts', 7) };
    const m = manifest([tenantModel('Invoice', {})], { entryPoints: [route, all], escapes: [{ kind: 'runAcrossTenants', source: lib('src/sync.ts', 9) }] });
    expect(tenancyUndeclared.run(m, ctx())).to.deep.equal([]);
    expect(tenancyUndeclared.run(m, other)).to.deep.equal([]);
    expect(tenancyUndeclared.run(m, listed)).to.have.length(1);
    expect(tenancyEscapeWithoutReason.run(m, ctx())).to.deep.equal([]);
    expect(tenancyEscapeWithoutReason.run(m, listed)).to.have.length(2);
  });

  it('TEN010 and TEN011 report what an entry point of a listed package reaches', () => {
    const open: TenancyEntryPoint = { kind: 'route', id: 'GET /open', tenancy: 'none', source: lib('lib/c.js', 1) };
    const scoped: TenancyEntryPoint = { kind: 'route', id: 'GET /scoped', tenancy: 'required', declared: 'TenantRoute', source: lib('lib/c.js', 5) };
    const reaches: TenancyReach[] = [
      { kind: 'query', entry: { kind: 'route', id: open.id }, model: 'Invoice', path: 'C.open -> S.s (injected)', source: lib('lib/s.js', 10) },
      { kind: 'escape', entry: { kind: 'route', id: scoped.id }, path: 'C.scoped -> S.s (injected)', source: lib('lib/s.js', 20) },
    ];
    const m = manifest([tenantModel('Invoice', {})], { entryPoints: [open, scoped], reaches });
    expect(flowUnscopedTenantQuery.run(m, ctx())).to.deep.equal([]);
    expect(flowTenantEscape.run(m, ctx())).to.deep.equal([]);
    expect(flowUnscopedTenantQuery.run(m, listed)).to.have.length(1);
    expect(flowTenantEscape.run(m, listed)).to.have.length(1);
  });
});
