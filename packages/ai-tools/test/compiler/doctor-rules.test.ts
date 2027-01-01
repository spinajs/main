import { expect } from 'chai';
import 'mocha';
import type { DoctorContext } from '@spinajs/compiler-api';
import type { AiToolEntry, ControllerEntry, Diagnostic, Manifest, RouteEntry, SourceRef } from '@spinajs/manifest';
import { sourceRef, testManifest } from '@spinajs/testing';
import { AI_TOOL_RULES } from '../../src/compiler/doctor-rules.js';
import plugin from '../../src/compiler/index.js';

const at = (line: number, pkg?: string): SourceRef => ({ ...sourceRef('src/tools.ts', pkg), line });

const SERVICE: AiToolEntry['target'] = { kind: 'service', className: 'InvoiceTools', member: 'archive' };
const ROUTE: AiToolEntry['target'] = { kind: 'route', controller: 'InvoicesController', handler: 'get', route: 'GET /invoices/:id' };

/** What the mark `@AiTool({ name })` alone leaves in the manifest. */
const bare = (name: string, over: Partial<AiToolEntry> = {}): AiToolEntry => ({ name, target: SERVICE, effect: 'write', origin: 'untrusted', source: at(1), ...over });

const complete = (name: string): AiToolEntry =>
  bare(name, { access: { permissions: ['invoice:update'] }, description: 'Archives one closed invoice.', outputSchema: 'spinajs/test-app/InvoiceView' });

const withTools = (...aiTools: AiToolEntry[]): Manifest => testManifest({ aiTools });

const source = sourceRef('src/controllers.ts');
const route = (fullPath: string, guards: Partial<RouteEntry>): RouteEntry => ({ method: 'get', path: fullPath, handler: 'get', fullPath, params: [], returnType: { text: 'Ok' }, policies: [], middlewares: [], source, ...guards });

/** A controller whose route `GET /invoices/:id` has the given guards, next to a route that has `@Access`. */
const controller = (guards: Partial<RouteEntry>, onClass: Partial<ControllerEntry> = {}): ControllerEntry => ({
  id: 'test-app:InvoicesController',
  className: 'InvoicesController',
  basePath: 'invoices',
  policies: [],
  middlewares: [],
  routes: [route('/invoices/:id', guards), route('/invoices', { access: ['invoice:list'] })],
  source,
  ...onClass,
});

const ctx: DoctorContext = { cwd: '.', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };

function run(code: string, manifest: Manifest): Diagnostic[] {
  const rule = AI_TOOL_RULES.find((r) => r.code === code);
  if (rule === undefined) throw new Error(`no rule ${code}`);
  return rule.run(manifest, ctx);
}

const all = (manifest: Manifest): Diagnostic[] => AI_TOOL_RULES.flatMap((rule) => rule.run(manifest, ctx));
const messages = (found: Diagnostic[]): string[] => found.map((d) => d.message);

describe('the doctor rules of @spinajs/ai-tools', () => {
  it('are AIT001, AIT002, AIT006 and AIT007, shipped on the compiler plugin', () => {
    expect(AI_TOOL_RULES.map((r) => r.code)).to.deep.equal(['AIT001', 'AIT002', 'AIT006', 'AIT007']);
    expect(plugin.doctorRules).to.equal(AI_TOOL_RULES);
  });

  it('report nothing for a complete service tool, a route tool under @Access and a manifest without tools', () => {
    expect(all(withTools(complete('billing.invoice.archive')))).to.deep.equal([]);
    expect(all(testManifest({ controllers: [controller({ access: ['invoice:read'] })], aiTools: [bare('billing.invoice.get', { target: ROUTE, effect: 'read' })] }))).to.deep.equal([]);
    expect(all(testManifest())).to.deep.equal([]);
  });

  it('AIT001: a service or function tool without access', () => {
    expect(run('AIT001', withTools(bare('billing.invoice.archive', { source: at(7) })))).to.deep.equal([
      { code: 'AIT001', severity: 'error', message: 'AI tool billing.invoice.archive has no access: a service tool names a permission or says why it is public, with access on its mark', source: at(7) },
    ]);
    expect(messages(run('AIT001', withTools(bare('ops.ping', { target: { kind: 'function', export: 'ping' } }))))).to.deep.equal([
      'AI tool ops.ping has no access: a function tool names a permission or says why it is public, with access on its mark',
    ]);
    expect(run('AIT001', withTools(bare('ops.ping', { access: { public: 'a liveness probe returns no data' } })))).to.deep.equal([]);
  });

  it('AIT001: a route tool without access whose route has no @Access', () => {
    const tool = bare('billing.invoice.get', { target: ROUTE, effect: 'read', source: at(4) });
    const reported = [
      { code: 'AIT001', severity: 'error', message: 'AI tool billing.invoice.get has no access, and its route GET /invoices/:id has no @Access: add @Access to the route, or access to the mark', source: at(4) },
    ];
    const policies = [[{ type: 'Authenticated' }]];
    const found = (entry: ControllerEntry, marked = tool): Diagnostic[] => run('AIT001', testManifest({ controllers: [entry], aiTools: [marked] }));
    expect(found(controller({}))).to.deep.equal(reported);
    expect(found(controller({ public: 'a price list' }))).to.deep.equal(reported);
    expect(found(controller({ policies }))).to.deep.equal(reported);
    expect(found(controller({ policies, access: ['invoice:read'] }))).to.deep.equal([]);
    expect(found(controller({}, { access: ['invoice:read'] }))).to.deep.equal([]);
    expect(found(controller({ access: [] }))).to.deep.equal([]);
    expect(found(controller({}), { ...tool, access: { permissions: ['invoice:read'] } })).to.deep.equal([]);
  });

  it('AIT001: finds @Access on a route of controllerBases, which has no entry point in authz', () => {
    const aiTools = [bare('billing.invoice.get', { target: ROUTE, effect: 'read' })];
    expect(run('AIT001', testManifest({ controllerBases: [controller({ access: ['invoice:read'] })], aiTools }))).to.deep.equal([]);
  });

  it('AIT002: every later tool of one name, with the place of the first, wherever they are declared', () => {
    const name = 'billing.invoice.get';
    const found = run('AIT002', withTools(bare(name, { source: at(3, '@acme/billing') }), bare(name, { source: at(9) }), bare(name, { target: ROUTE, source: at(12) }), bare('billing.invoice.list')));
    const message = 'AI tool billing.invoice.get has the name of another tool, declared at @acme/billing/src/tools.ts:3';
    expect(found).to.deep.equal([
      { code: 'AIT002', severity: 'error', message, source: at(9) },
      { code: 'AIT002', severity: 'error', message, source: at(12) },
    ]);
  });

  it('AIT006: a service or function tool without a description, or with an empty one, as a warning', () => {
    const found = run(
      'AIT006',
      withTools(
        bare('billing.invoice.archive'),
        bare('ops.ping', { target: { kind: 'function' }, description: '', source: at(5) }),
        bare('billing.invoice.close', { description: 'Closes one invoice.' }),
        bare('billing.invoice.get', { target: ROUTE }),
      ),
    );
    expect(found).to.deep.equal([
      { code: 'AIT006', severity: 'warning', message: 'AI tool billing.invoice.archive has no description: an agent chooses a tool by it. Add description to its mark', source: at(1) },
      { code: 'AIT006', severity: 'warning', message: 'AI tool ops.ping has no description: an agent chooses a tool by it. Add description to its mark', source: at(5) },
    ]);
  });

  it('AIT007: a service or function tool without an output schema, as a warning', () => {
    const found = run(
      'AIT007',
      withTools(
        bare('billing.invoice.archive'),
        bare('ops.ping', { target: { kind: 'function' }, source: at(5) }),
        bare('billing.invoice.close', { outputSchema: 'spinajs/test-app/InvoiceView' }),
        bare('billing.invoice.get', { target: ROUTE }),
      ),
    );
    expect(found).to.deep.equal([
      { code: 'AIT007', severity: 'warning', message: 'AI tool billing.invoice.archive has no output schema: a service tool states what it returns with output on its mark', source: at(1) },
      { code: 'AIT007', severity: 'warning', message: 'AI tool ops.ping has no output schema: a function tool states what it returns with output on its mark', source: at(5) },
    ]);
  });

  it('judge the tools of every package: doctor sets the findings of other packages apart itself', () => {
    const found = all(withTools(bare('sync.jobs.start', { source: at(1, '@acme/sync') })));
    expect(found.map((d) => d.code)).to.deep.equal(['AIT001', 'AIT006', 'AIT007']);
  });
});
