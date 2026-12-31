import { expect } from 'chai';
import 'mocha';
import { diffManifest, mergeFragments, renderMarkdown, validateFragment } from '../src/index.js';
import type { AiToolEntry, Change, Manifest } from '../src/index.js';
import { fragment, manifestWith, src } from './support.js';

const meta = { app: { name: 'app', version: '1.0.0', root: '.', outDir: 'lib' }, packages: [], generatedAt: '2026-01-01T00:00:00.000Z' };

const tool = (name: string, over: Partial<AiToolEntry> = {}): AiToolEntry => ({
  name,
  target: { kind: 'service', className: 'InvoiceTools', member: 'get' },
  effect: 'write',
  origin: 'untrusted',
  source: src(),
  ...over,
});

const routeTarget: AiToolEntry['target'] = { kind: 'route', controller: 'InvoicesController', handler: 'get', route: 'GET /invoices/:id' };
const guarded: AiToolEntry['access'] = { permissions: ['invoice:update', 'invoice:admin'], resource: { type: 'invoice', arg: 'id' }, domain: 'billing' };

const withTools = (...aiTools: AiToolEntry[]): Manifest => manifestWith({ aiTools });
const rows = (base: Manifest, head: Manifest): Change[] => diffManifest(base, head).changes.filter((c) => c.section === 'aiTools');
const objectSchema = (required: string[], properties: object): object => ({ type: 'object', properties, required });

describe('manifest aiTools section', () => {
  it('validates a fragment whose tools are a route, a service method and a function', () => {
    const aiTools = [
      tool('billing.invoice.get', { target: routeTarget, effect: 'read', description: 'Reads one invoice.', inputSchema: 'spinajs/app/InvoiceQuery' }),
      tool('billing.invoice.archive', { access: guarded, outputSchema: 'spinajs/app/InvoiceView', title: 'Archive an invoice' }),
      tool('ops.ping', { target: { kind: 'function', export: 'ping' }, effect: 'read', origin: 'trusted', access: { public: 'a liveness probe returns no data' } }),
    ];
    expect(validateFragment(fragment('app', { aiTools }))).to.deep.equal([]);
  });

  it('rejects a tool with an effect or a target kind the section does not know', () => {
    const broken = (over: object): unknown => ({ ...fragment('app'), aiTools: [{ ...tool('billing.invoice.get'), ...over }] });
    expect(validateFragment(broken({ effect: 'delete' }))).to.not.deep.equal([]);
    expect(validateFragment(broken({ target: { kind: 'command', className: 'ClearCache', command: 'cache:clear' } }))).to.not.deep.equal([]);
  });

  it('merges the tools of the dependencies first, then the app, and omits the section when no package has a tool', () => {
    const merged = mergeFragments(fragment('app', { aiTools: [tool('app.report.run')] }), [fragment('billing', { aiTools: [tool('billing.invoice.get')] })], meta);
    expect(merged.aiTools?.map((t) => t.name)).to.deep.equal(['billing.invoice.get', 'app.report.run']);
    expect(mergeFragments(fragment('app'), [fragment('billing')], meta)).to.not.have.property('aiTools');
  });

  it('reports nothing when both sides have the same tools, or none', () => {
    const both = withTools(tool('billing.invoice.get', { access: guarded }));
    expect(rows(both, both)).to.deep.equal([]);
    expect(rows(manifestWith(), manifestWith())).to.deep.equal([]);
  });

  it('lists an added tool with what it runs and how it is guarded, and a removed tool as breaking', () => {
    const base = withTools(tool('billing.invoice.archive'));
    const head = withTools(
      tool('ops.ping', { target: { kind: 'function', export: 'ping' }, effect: 'read', access: { public: 'a liveness probe returns no data' } }),
      tool('billing.invoice.get', { target: routeTarget, effect: 'read', access: guarded }),
    );
    expect(rows(base, head)).to.deep.equal([
      { section: 'aiTools', kind: 'removed', id: 'billing.invoice.archive', breaking: true, detail: 'no longer a tool' },
      { section: 'aiTools', kind: 'added', id: 'billing.invoice.get', breaking: false, detail: 'new tool (runs route GET /invoices/:id, effect read, access invoice:admin OR invoice:update on invoice (argument id) in billing, origin untrusted)' },
      { section: 'aiTools', kind: 'added', id: 'ops.ping', breaking: false, detail: 'new tool (runs function ping, effect read, access public, origin untrusted)' },
    ]);
  });

  it('lists what changed on a tool and marks a weaker guard as a widening', () => {
    const base = withTools(tool('billing.invoice.archive', { access: guarded }));
    const head = withTools(tool('billing.invoice.archive', { effect: 'read', origin: 'trusted' }));
    const diff = diffManifest(base, head);
    expect(diff.changes).to.deep.equal([
      { section: 'aiTools', kind: 'changed', id: 'billing.invoice.archive', breaking: false, widening: true, detail: 'effect changed from write to read; access changed from invoice:admin OR invoice:update on invoice (argument id) in billing to not stated; origin changed from untrusted to trusted' },
    ]);
    expect(diff.breaking).to.equal(false);
    expect(diff.widening).to.equal(true);

    const report = renderMarkdown(diff);
    expect(report).to.contain('AI tools: a tool is guarded less than before, or that could not be ruled out (see aiTools)');
    expect(report).to.not.contain('Access: widened');
    expect(report).to.contain('| changed | `billing.invoice.archive` | no | effect changed from write to read;');
    expect(report).to.contain('origin changed from untrusted to trusted (widening) |');
  });

  it('does not mark a stronger effect, a stricter origin or another target as a widening', () => {
    const base = withTools(tool('billing.invoice.archive', { effect: 'read', origin: 'trusted', access: guarded }));
    const head = withTools(tool('billing.invoice.archive', { target: { kind: 'service', className: 'InvoiceTools', member: 'archive' }, access: guarded }));
    expect(rows(base, head)).to.deep.equal([
      { section: 'aiTools', kind: 'changed', id: 'billing.invoice.archive', breaking: false, detail: 'runs changed from service InvoiceTools.get to service InvoiceTools.archive; effect changed from read to write; origin changed from trusted to untrusted' },
    ]);
    expect(diffManifest(base, head)).to.not.have.property('widening');
  });

  const widens = (before: Partial<AiToolEntry>, after: Partial<AiToolEntry>): boolean =>
    diffManifest(withTools(tool('billing.invoice.archive', before)), withTools(tool('billing.invoice.archive', after))).widening === true;
  const archiveAccess = { permissions: ['invoice:update'], resource: { type: 'invoice', arg: 'id' }, domain: 'billing' };

  it('marks a write that becomes a read as a widening, on its own', () => {
    expect(widens({ effect: 'write' }, { effect: 'read' })).to.equal(true);
  });

  it('marks an untrusted result that becomes trusted as a widening, on its own', () => {
    expect(widens({ origin: 'untrusted' }, { origin: 'trusted' })).to.equal(true);
  });

  it('does not mark a public tool that now needs a permission as a widening', () => {
    expect(widens({ access: { public: 'a liveness probe returns no data' } }, { access: archiveAccess })).to.equal(false);
  });

  it('does not mark a permission taken off the list as a widening', () => {
    expect(widens({ access: guarded }, { access: archiveAccess })).to.equal(false);
  });

  it('marks every other change of access as a widening', () => {
    expect(widens({ access: archiveAccess }, { access: guarded }), 'a permission added').to.equal(true);
    expect(widens({ access: guarded }, { access: { ...archiveAccess, resource: { type: 'order', arg: 'id' } } }), 'another resource').to.equal(true);
    expect(widens({ access: guarded }, { access: { ...archiveAccess, domain: 'sales' } }), 'another domain').to.equal(true);
    expect(widens({ access: archiveAccess }, { access: { public: 'a liveness probe returns no data' } }), 'made public').to.equal(true);
    expect(widens({}, { access: archiveAccess }), 'not stated before').to.equal(true);
  });

  it('says that a route tool without its own access has the access of its route', () => {
    expect(rows(manifestWith(), withTools(tool('billing.invoice.get', { target: routeTarget, effect: 'read' })))).to.deep.equal([
      { section: 'aiTools', kind: 'added', id: 'billing.invoice.get', breaking: false, detail: 'new tool (runs route GET /invoices/:id, effect read, access taken from its route, origin untrusted)' },
    ]);
  });

  it('compares the input schema as what a caller sends and the output schema as what it reads', () => {
    const view = objectSchema(['total'], { total: { type: 'number' } });
    const base = manifestWith({
      aiTools: [tool('billing.invoice.get', { inputSchema: 'app/Query', outputSchema: 'app/View' })],
      schemas: { 'app/Query': objectSchema([], { id: { type: 'string' } }), 'app/View': view },
    });
    const head = manifestWith({
      aiTools: [tool('billing.invoice.get', { inputSchema: 'app/Query' })],
      schemas: { 'app/Query': objectSchema(['id'], { id: { type: 'string' }, note: { type: 'string' } }), 'app/View': view },
    });
    expect(rows(base, head)).to.deep.equal([
      { section: 'aiTools', kind: 'changed', id: 'billing.invoice.get', breaking: true, detail: 'input.note property added; input.id is now required; output schema removed' },
    ]);
  });
});
