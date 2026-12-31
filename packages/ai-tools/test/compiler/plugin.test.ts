import { expect } from 'chai';
import 'mocha';
import { analyzePackage } from '@spinajs/compiler';
import { validateFragment, type AiToolEntry, type ManifestFragment } from '@spinajs/manifest';
import plugin from '../../src/compiler/index.js';

const FIXTURE = 'test/fixtures/compiler/app';
const LEFT_OUT = 'the tool is left out of the manifest';

describe('the compiler plugin of @spinajs/ai-tools', function () {
  this.timeout(120000);
  let fragment: ManifestFragment;

  const tool = (name: string): AiToolEntry => {
    const found = fragment.aiTools?.find((t) => t.name === name);
    if (found === undefined) throw new Error(`no tool ${name}`);
    return found;
  };

  before(async () => {
    fragment = await analyzePackage({ tsconfig: `${FIXTURE}/tsconfig.json`, packageRoot: FIXTURE, plugins: [plugin] });
  });

  it('records one tool per readable mark, sorted by source, in a valid fragment', () => {
    expect(fragment.aiTools?.map((t) => [t.name, t.target.kind, t.source.file])).to.deep.equal([
      ['billing.invoice.list', 'route', 'src/controllers.ts'],
      ['billing.invoice.close', 'route', 'src/controllers.ts'],
      ['billing.invoice.plain', 'route', 'src/foreign.ts'],
      ['ops.ping', 'function', 'src/functions.ts'],
      ['ops.report', 'function', 'src/functions.ts'],
      ['billing.invoice.archive', 'service', 'src/services.ts'],
      ['billing.invoice.export', 'service', 'src/services.ts'],
    ]);
    expect(validateFragment(fragment)).to.deep.equal([]);
    expect(fragment.diagnostics.filter((d) => d.code.startsWith('PLG'))).to.deep.equal([]);
  });

  it('says what each tool runs: a route for a handler of a controller, a service method otherwise', () => {
    expect(tool('billing.invoice.list').target).to.deep.equal({ kind: 'route', controller: 'InvoicesController', handler: 'open', route: 'GET /invoices/open' });
    expect(tool('billing.invoice.plain').target).to.deep.equal({ kind: 'route', controller: 'InvoicesController', handler: 'plain', route: 'GET /invoices/plain' });
    expect(tool('billing.invoice.archive').target).to.deep.equal({ kind: 'service', className: 'InvoiceTools', member: 'archive' });
    expect(tool('ops.ping').target).to.deep.equal({ kind: 'function', export: 'ping' });
    const routeIds = fragment.authz?.entryPoints.filter((e) => e.kind === 'route').map((e) => e.id);
    expect(routeIds).to.include.members(['GET /invoices/open', 'GET /invoices/plain']);
  });

  it('takes the effect of the mark, else of the HTTP verb for a route and the default for everything else', () => {
    expect(tool('billing.invoice.list').effect).to.equal('read');
    expect(tool('billing.invoice.plain').effect).to.equal('read');
    expect(tool('billing.invoice.close').effect).to.equal('write');
    expect(tool('billing.invoice.archive').effect).to.equal('write');
    expect(tool('billing.invoice.export').effect).to.equal('read');
    expect(tool('ops.ping').effect).to.equal('read');
  });

  it('records the other options of the mark, and leaves out those it does not state', () => {
    const { origin, description, title } = tool('billing.invoice.export');
    expect({ origin, description, title }).to.deep.equal({ origin: 'trusted', description: undefined, title: 'Export invoices' });
    const plain = tool('billing.invoice.archive');
    expect([plain.origin, plain.description]).to.deep.equal(['untrusted', 'Archives the closed invoices.']);
    expect(plain).to.not.have.property('title');
    expect(tool('billing.invoice.export')).to.not.have.property('description');
  });

  it('records access as permissions, with the resource of fromArg and the domain, or as a public reason', () => {
    expect(tool('billing.invoice.archive').access).to.deep.equal({ permissions: ['invoice:update'] });
    expect(tool('billing.invoice.export').access).to.deep.equal({ permissions: ['invoice:read', 'invoice:export'], resource: { type: 'invoice', arg: 'id' }, domain: 'billing' });
    expect(tool('ops.ping').access).to.deep.equal({ public: 'a liveness probe returns no data' });
    expect(tool('billing.invoice.list')).to.not.have.property('access');
  });

  it('names the derived schema of a class, and publishes a literal schema under the tool name', () => {
    expect(tool('billing.invoice.export').inputSchema).to.equal('spinajs/ai-tools-fixture/InvoiceQuery');
    expect(tool('billing.invoice.export').outputSchema).to.equal('spinajs/ai-tools-fixture/InvoiceView');
    expect(fragment.schemas['spinajs/ai-tools-fixture/InvoiceQuery']).to.have.property('type', 'object');
    const inline = 'spinajs/ai-tools-fixture/aiTools/billing.invoice.archive/input';
    expect(tool('billing.invoice.archive').inputSchema).to.equal(inline);
    expect(fragment.schemas).to.have.deep.property(inline, { $id: inline, type: 'object', properties: { before: { type: 'string' } } });
    expect(tool('ops.ping')).to.not.have.property('inputSchema');
    expect(fragment.schemas['spinajs/ai-tools-fixture/aiTools/ops.ping/output']).to.deep.equal({ $id: 'spinajs/ai-tools-fixture/aiTools/ops.ping/output', type: 'string' });
  });

  it('reads a mark under another import name, a constant and a fixed resource, and gives no export to a tool of an export list', () => {
    const { target, access } = tool('ops.report');
    expect(target).to.deep.equal({ kind: 'function' });
    expect(access).to.deep.equal({ permissions: ['report:read'], resource: { type: 'report', id: 'monthly' } });
  });

  it('names in AIT100 the option it cannot read', () => {
    const messageAt = (line: number) => fragment.diagnostics.find((d) => d.code === 'AIT100' && d.source?.line === line)?.message;
    expect([23, 26, 29, 32].map(messageAt)).to.deep.equal([
      `this AI tool mark cannot be read: its options have no name: value member; ${LEFT_OUT}`,
      `this AI tool mark cannot be read: access must state permission or public at the mark; ${LEFT_OUT}`,
      `this AI tool mark cannot be read: resource must be fromArg(arg, type) or { type, id }, with literal values; ${LEFT_OUT}`,
      `this AI tool mark cannot be read: input must be a class or a JSON Schema literal; ${LEFT_OUT}`,
    ]);
  });

  it('reports a mark it cannot read or place as an error at the mark, and records no tool for it', () => {
    const found = fragment.diagnostics.filter((d) => d.code.startsWith('AIT'));
    expect(found.map((d) => [d.code, d.severity, d.source?.file, d.source?.line])).to.deep.equal([
      ['AIT100', 'error', 'src/broken.ts', 8],
      ['AIT100', 'error', 'src/broken.ts', 11],
      ['AIT101', 'error', 'src/broken.ts', 15],
      ['AIT102', 'error', 'src/broken.ts', 16],
      ['AIT100', 'error', 'src/broken.ts', 23],
      ['AIT100', 'error', 'src/broken.ts', 26],
      ['AIT100', 'error', 'src/broken.ts', 29],
      ['AIT100', 'error', 'src/broken.ts', 32],
    ]);
    expect(found.slice(0, 4).map((d) => d.message)).to.deep.equal([
      `this AI tool mark cannot be read: name must be a string, as a literal or a constant; ${LEFT_OUT}`,
      `this AI tool mark cannot be read: its options must be an object literal at the mark; ${LEFT_OUT}`,
      `aiToolForRoute(InvoicesController, 'missing') names no route the build knows; ${LEFT_OUT}`,
      `this AI tool is marked effect: 'read' on PUT /invoices/close; a PUT, PATCH or DELETE route is never a read. Remove the effect or mark it 'write'; ${LEFT_OUT}`,
    ]);
    expect(fragment.aiTools?.some((t) => t.name.startsWith('billing.broken') || t.name.startsWith('billing.dynamic'))).to.equal(false);
  });
});
