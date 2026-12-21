import 'mocha';
import { expect } from 'chai';
import { accessOf, permissionMatrix } from '@spinajs/authz-verify';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { dataMap } from '@spinajs/manifest';
import type { ModelEntry } from '@spinajs/manifest';

import * as compliance from '../src/index.js';
import { EvidenceSource, collectEvidence } from '../src/index.js';
import type { EvidenceBundle } from '../src/index.js';
import { AccessMatrixSource, manifestPolicy } from '../src/sections/access-matrix.js';
import { EntryPointsSource, entryPointRows } from '../src/sections/entry-points.js';
import { authzSection, manifestWith, src, twoRoleIR, withPolicy } from './fixtures/manifest.js';

const window = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') };
const section = (bundle: EvidenceBundle, id: string): unknown => bundle.sections.find((s) => s.id === id)?.data;
const STATIC = new Set(['access-matrix', 'data-map', 'entry-points']);
// The activity sections are registered too; this file pins the manifest ones.
const manifestOnly = (bundle: EvidenceBundle): { sections: EvidenceBundle['sections']; notes: string[] } => ({ sections: bundle.sections.filter((s) => STATIC.has(s.id)), notes: bundle.notes.filter((n) => STATIC.has(n.slice(0, n.indexOf(':')))) });
const model = (id: string, tableName: string): ModelEntry => ({ id, className: id.slice(id.indexOf(':') + 1), tableName, columns: [], relations: [], source: src() });

describe('static evidence sections', () => {
  it('access-matrix: rates every role against every permission as accessOf does', async () => {
    const ir = twoRoleIR();
    const manifest = manifestWith({ authz: withPolicy(ir) });
    const data = (await new AccessMatrixSource().collect(manifest))!.data;
    expect(section(await collectEvidence(manifest, window), 'access-matrix')).to.deep.equal(data);
    const matrix = permissionMatrix(ir);
    expect(data.roles).to.deep.equal(['accountant', 'clerk']);
    expect(data.permissions).to.deep.equal(['invoice:approve', 'invoice:read']);
    for (const role of data.roles) for (const p of data.permissions) expect(data.cells[role][p], `${role} ${p}`).to.equal(accessOf(matrix, `role:${role}`, p));
    expect(data.cells).to.deep.equal({ accountant: { 'invoice:approve': 'always', 'invoice:read': 'always' }, clerk: { 'invoice:approve': 'never', 'invoice:read': 'always' } });
    expect(data.everyone).to.deep.equal({});
    expect(data.opaque).to.deep.equal({});
    const legacy = twoRoleIR();
    legacy.opaque = [{ kind: 'model', name: 'legacy' }];
    expect((await new AccessMatrixSource().collect(manifestWith({ authz: withPolicy(legacy) })))!.data.opaque).to.deep.equal({ 'invoice:approve': [{ kind: 'model', name: 'legacy' }], 'invoice:read': [{ kind: 'model', name: 'legacy' }] });
  });

  it('access-matrix: a manifest without a policy IR omits the section and says why', async () => {
    const bundle = await collectEvidence(manifestWith({ authz: authzSection() }), window);
    expect(bundle.sections.map((s) => s.id)).to.not.include('access-matrix');
    expect(bundle.notes).to.include('access-matrix: the manifest has no policy IR: run spinajs authz:compile, then spinajs build');
  });

  it('access-matrix: an IR that is not a valid policy IR is refused', () => {
    expect(() => manifestPolicy('{"version":1}')).to.throw(InvalidArgument, 'not a policy IR');
    expect(() => manifestPolicy(JSON.stringify({ ...twoRoleIR(), policyHash: 'deadbeef' }))).to.throw(InvalidArgument, 'not a policy IR');
    const ir = twoRoleIR();
    ir.permissions['invoice:read'] = { type: 'invoice', relation: 'missing', list: true, source: { origin: 'config:authz' } };
    expect(() => manifestPolicy(JSON.stringify(ir))).to.throw(InvalidArgument, 'invalid');
    const malformed = { ...twoRoleIR(), types: { invoice: 5 } };
    expect(() => manifestPolicy(JSON.stringify(malformed))).to.throw(InvalidArgument, 'the manifest authz.ir is invalid');
  });

  it('entry-points: lists every entry point with its access, public ones flagged', async () => {
    const authz = authzSection({
      entryPoints: [
        { kind: 'route', id: 'GET /health', access: [[{ type: 'Public', options: ['load balancer probe'] }]], source: src() },
        { kind: 'route', id: 'POST /invoices', access: [[{ type: 'AccessPolicy', options: ['invoice:approve'] }]], source: src() },
        { kind: 'route', id: 'GET /invoices', access: [[{ type: 'AccessPolicy', options: ['invoice:read', { allowAnonymous: true }] }]], source: src() },
        { kind: 'route', id: 'GET /status', access: [[{ type: 'AccessPolicy', options: ['invoice:read'] }], [{ type: 'AllowAnonymous' }]], source: src() },
        { kind: 'cli', id: 'invoices:close', access: [], system: 'unattended', source: src() },
        { kind: 'schedule', id: 'nightly', access: [], source: src() },
        { kind: 'route', id: 'GET /open', access: [], source: src() },
      ],
    });
    const rows = (await new EntryPointsSource().collect(manifestWith({ authz })))!.data;
    expect(section(await collectEvidence(manifestWith({ authz }), window), 'entry-points')).to.deep.equal(rows);
    expect(rows.map((r) => [r.kind, r.id, r.public, r.anonymous])).to.deep.equal([
      ['cli', 'invoices:close', false, false],
      ['route', 'GET /health', true, true],
      ['route', 'GET /invoices', false, true],
      ['route', 'GET /open', true, true],
      ['route', 'GET /status', true, true],
      ['route', 'POST /invoices', false, false],
      ['schedule', 'nightly', false, false],
    ]);
    expect(rows[0].system).to.equal('unattended');
    expect(rows[1].access).to.deep.equal([[{ type: 'Public', options: ['load balancer probe'] }]]);
  });

  it('entry-points: an empty access group opens nothing, since the route builder drops it', () => {
    const rows = entryPointRows(
      authzSection({
        entryPoints: [
          { kind: 'route', id: 'GET /guarded', access: [[], [{ type: 'AccessPolicy', options: ['invoice:read'] }]], source: src() },
          { kind: 'route', id: 'GET /empty', access: [[]], source: src() },
        ],
      }),
    );
    expect(rows.map((r) => [r.id, r.public, r.anonymous])).to.deep.equal([
      ['GET /empty', true, true],
      ['GET /guarded', false, false],
    ]);
  });

  it('data-map: equals dataMap(manifest), and is omitted with a note when nothing is personal', async () => {
    const manifest = manifestWith({ models: [model('app:User', 'users')], personalData: [{ model: 'app:User', subject: true, source: src() }, { model: 'app:User', column: 'Email', category: 'contact', source: src() }] });
    expect(section(await collectEvidence(manifest, window), 'data-map')).to.deep.equal(dataMap(manifest));
    const none = manifestOnly(await collectEvidence(manifestWith(), window));
    expect(none.sections).to.deep.equal([]);
    expect(none.notes).to.deep.equal([
      'access-matrix: the manifest has no policy IR: run spinajs authz:compile, then spinajs build',
      'data-map: the manifest has no personalData section: no package declares @PersonalData or a data subject',
      'entry-points: the manifest has no authz section: no package declares a resource, permission or entry point',
    ]);
  });

  it('collectEvidence copies the manifest and policy hashes, orders sections by id and refuses a window that ends first', async () => {
    const ir = twoRoleIR();
    const manifest = manifestWith({ hash: 'b'.repeat(64), authz: withPolicy(ir), models: [model('app:User', 'users')], personalData: [{ model: 'app:User', subject: true, source: src() }] });
    const full = await collectEvidence(manifest, window);
    const bundle = { ...full, ...manifestOnly(full) };
    expect(bundle.manifestHash).to.equal('b'.repeat(64));
    expect(bundle.policyHash).to.equal(manifest.authz?.policyHash);
    expect(bundle.window).to.equal(window);
    expect(bundle.sections.map((s) => [s.id, s.sources])).to.deep.equal([
      ['access-matrix', ['manifest']],
      ['data-map', ['manifest']],
      ['entry-points', ['manifest']],
    ]);
    expect(bundle.notes).to.deep.equal([]);
    expect((await collectEvidence(manifestWith(), window)).policyHash).to.equal(undefined);
    for (const bad of [{ from: window.to, to: window.from }, { from: new Date('nope'), to: window.to }, { from: window.from, to: new Date('nope') }]) {
      await collectEvidence(manifest, bad).then(
        () => expect.fail('resolved'),
        (e: unknown) => expect(e).to.be.instanceOf(InvalidArgument),
      );
    }
  });

  describe('a registered source', () => {
    class SilentSource extends EvidenceSource {
      public readonly id: string = 'zz-silent';
      public collect(): Promise<undefined> {
        return Promise.resolve(undefined);
      }
    }
    class FailingSource extends EvidenceSource {
      public readonly id: string = 'zz-failing';
      public collect(): Promise<undefined> {
        return Promise.reject(new Error('backup report unreadable'));
      }
    }

    const registered = async (source: typeof SilentSource | typeof FailingSource, fn: () => Promise<void>): Promise<void> => {
      DI.register(source).as(EvidenceSource);
      DI.uncache(Array.ofType(EvidenceSource));
      try {
        await fn();
      } finally {
        DI.unregister(source);
        DI.uncache(source);
        DI.uncache(Array.ofType(EvidenceSource));
      }
    };

    it('without missing gives the default note', () => registered(SilentSource, async () => {
      expect((await collectEvidence(manifestWith(), window)).notes).to.include('zz-silent: no input for this section');
    }));

    it('that throws fails the bundle with its error', () => registered(FailingSource, async () => {
      await collectEvidence(manifestWith(), window).then(
        () => expect.fail('resolved'),
        (e: unknown) => expect(e).to.be.instanceOf(Error).with.property('message', 'backup report unreadable'),
      );
    }));
  });

  // The sources register themselves with DI; an application adds its own by extending EvidenceSource, never a built-in one.
  it('exports EvidenceSource, collectEvidence, the controls and writeEvidence, and none of the built-in sources or their helpers', () => {
    expect(Object.keys(compliance).sort()).to.deep.equal(['CONTROL_MAP', 'EvidenceSource', 'collectEvidence', 'controlsOf', 'writeEvidence']);
    expect(DI.resolve(Array.ofType(EvidenceSource))).to.have.length(8);
  });
});
