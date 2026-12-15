import { expect } from 'chai';
import 'mocha';
import { hashManifest, mergeFragments } from '../src/index.js';
import type { Manifest } from '../src/index.js';
import { controller, fragment, route, service, src } from './support.js';

const meta = (names: string[]): { app: Manifest['app']; packages: Manifest['packages']; generatedAt: string } => ({
  app: { name: 'app', version: '1.0.0', root: '.', outDir: 'lib' },
  packages: names.map((name) => ({ name, version: '1.0.0', entry: 'lib/index.js', outDir: 'lib', fragment: `${name}/lib/manifest.fragment.json` })),
  generatedAt: '2026-01-01T00:00:00.000Z',
});

describe('mergeFragments', () => {
  it('takes scanFiles from the app only: a dependency declares no dirs of the app', () => {
    const scanFile = (pkg: string) => ({ section: 'schedules' as const, source: { file: 'src/x.ts', line: 1, col: 1, package: pkg } });
    const dep = fragment('dep', { scanFiles: [scanFile('dep')] });
    expect(mergeFragments(fragment('app', { scanFiles: [scanFile('app')] }), [dep], meta(['dep', 'app'])).scanFiles?.map((f) => f.source.package)).to.deep.equal(['app']);
    expect(mergeFragments(fragment('app'), [dep], meta(['dep', 'app'])).scanFiles).to.equal(undefined);
  });

  it('records the build environment, which the hash covers but not the app root', () => {
    const build = (buildEnv: string | undefined, root = '.') => mergeFragments(fragment('app'), [], { ...meta(['app']), app: { ...meta(['app']).app, root }, buildEnv });
    expect(build(undefined)).to.not.have.property('buildEnv');
    expect(build('production').buildEnv).to.equal('production');
    expect(build('production', '/other/checkout').hash).to.equal(build('production').hash);
    expect(build('production').hash).to.not.equal(build('development').hash);
  });

  it('records the global route middlewares of the build configuration, which the hash covers', () => {
    const build = (globalRouteMiddlewares?: Manifest['globalRouteMiddlewares']) => mergeFragments(fragment('app'), [], { ...meta(['app']), globalRouteMiddlewares });
    expect(build(undefined)).to.not.have.property('globalRouteMiddlewares');
    expect(build([])).to.not.have.property('globalRouteMiddlewares');
    expect(build([{ type: 'RouteTiming' }]).globalRouteMiddlewares).to.deep.equal([{ type: 'RouteTiming' }]);
    expect(build([{ type: 'RouteTiming' }]).hash).to.not.equal(build(undefined).hash);
  });

  it('records the tenancy.orm defaults of the build configuration, which the hash covers', () => {
    const build = (tenancyDefaults?: Manifest['tenancyDefaults']) => mergeFragments(fragment('app'), [], { ...meta(['app']), tenancyDefaults });
    expect(build(undefined)).to.not.have.property('tenancyDefaults');
    expect(build({})).to.not.have.property('tenancyDefaults');
    expect(build({ isolation: 'schema', column: false, rls: true }).tenancyDefaults).to.deep.equal({ isolation: 'schema', column: false, rls: true });
    expect(build({ rls: true }).hash).to.not.equal(build(undefined).hash);
  });

  it('records the compiler version, which the hash leaves out like generatedAt', () => {
    const build = (compilerVersion: string | undefined) => mergeFragments(fragment('app'), [], { ...meta(['app']), compilerVersion });
    expect(build(undefined)).to.not.have.property('compilerVersion');
    expect(build('4.0.0').compilerVersion).to.equal('4.0.0');
    expect(build('4.0.0').hash).to.equal(build(undefined).hash);
    expect(build('4.1.0').hash).to.equal(build('4.0.0').hash);
  });

  it('prefixes ids with package names and concatenates arrays', () => {
    const app = fragment('app', { services: [service('app', 'A')] });
    const dep = fragment('dep', { services: [service('dep', 'B')] });
    const m = mergeFragments(app, [dep], meta(['dep', 'app']));
    expect(m.services.map((s) => s.id)).to.have.members(['app:A', 'dep:B']);
  });

  it('does not double-prefix ids that already carry the package', () => {
    const s = { ...service('dep', 'B'), id: 'dep:B' };
    const m = mergeFragments(fragment('app'), [fragment('dep', { services: [s] })], meta(['dep', 'app']));
    expect(m.services[0].id).to.equal('dep:B');
  });

  it('keeps socket contract ids as written: the code and the controller entry bind the literal id', () => {
    const contract = (id: string) => ({ id, commands: {}, events: {}, clientEvents: {}, source: src('app') });
    const m = mergeFragments(fragment('app', { socketContracts: [contract('notes.v1'), contract('app:NOTES')] }), [fragment('dep', { socketContracts: [contract('dep.v1')] })], meta(['dep', 'app']));
    expect(m.socketContracts.map((c) => c.id)).to.have.members(['notes.v1', 'app:NOTES', 'dep.v1']);
  });

  it('keeps fullPath as the fragment recorded it', () => {
    const app = fragment('app', { controllers: [controller('app', 'C', '/users', [route('/x', '//users//x'), route('', '/users/h')])] });
    const m = mergeFragments(app, [], meta(['app']));
    expect(m.controllers[0].routes.map((r) => r.fullPath)).to.deep.equal(['//users//x', '/users/h']);
  });

  it('reports duplicate registeredAs across packages as info', () => {
    const app = fragment('app', { services: [service('app', 'Mine', ['Log'])] });
    const dep = fragment('dep', { services: [service('dep', 'Theirs', ['Log'])] });
    const m = mergeFragments(app, [dep], meta(['dep', 'app']));
    const d = m.diagnostics.filter((x) => x.code === 'duplicate-registration');
    expect(d).to.have.length(1);
    expect(d[0].severity).to.equal('info');
  });

  it('does not flag the same key registered twice inside one package', () => {
    const app = fragment('app', { services: [service('app', 'A', ['Log']), service('app', 'B', ['Log'])] });
    expect(mergeFragments(app, [], meta(['app'])).diagnostics).to.have.length(0);
  });

  it('copies schemas, including config module schemas', () => {
    const dep = fragment('dep', {
      schemas: { 'dep.config': { type: 'object' } },
      configModules: [{ module: 'dep', schemaId: 'dep.config', source: src('dep') }],
    });
    const m = mergeFragments(fragment('app', { schemas: { Dto: { type: 'string' } } }), [dep], meta(['dep', 'app']));
    expect(Object.keys(m.schemas)).to.have.members(['dep.config', 'Dto']);
    expect(m.configModules).to.have.length(1);
  });

  it('emits schema-id-collision when the same $id has different content', () => {
    const a = fragment('app', { schemas: { Dto: { type: 'string' } } });
    const b = fragment('dep', { schemas: { Dto: { type: 'number' } } });
    const m = mergeFragments(a, [b], meta(['dep', 'app']));
    const d = m.diagnostics.filter((x) => x.code === 'schema-id-collision');
    expect(d).to.have.length(1);
    expect(d[0].severity).to.equal('error');
  });

  it('accepts identical schemas under the same $id', () => {
    const a = fragment('app', { schemas: { Dto: { type: 'string' } } });
    const b = fragment('dep', { schemas: { Dto: { type: 'string' } } });
    expect(mergeFragments(a, [b], meta(['dep', 'app'])).diagnostics).to.have.length(0);
  });

  it('keeps fragment diagnostics and stamps app, packages and hash', () => {
    const dep = fragment('dep', { diagnostics: [{ code: 'X', severity: 'warning', message: 'm' }] });
    const m = mergeFragments(fragment('app'), [dep], meta(['dep', 'app']));
    expect(m.manifestVersion).to.equal(2);
    expect(m.app.name).to.equal('app');
    expect(m.packages).to.have.length(2);
    expect(m.diagnostics.map((x) => x.code)).to.deep.equal(['X']);
    expect(m.hash).to.equal(hashManifest(m));
  });

  it('does not mutate its inputs', () => {
    const app = fragment('app', { controllers: [controller('app', 'C', '/a', [route('/b')])] });
    const before = JSON.stringify(app);
    mergeFragments(app, [], meta(['app']));
    expect(JSON.stringify(app)).to.equal(before);
  });
});
