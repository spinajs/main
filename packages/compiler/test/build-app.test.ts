import { expect } from 'chai';
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyzePackage } from '../src/analyze-package.js';
import { buildAppManifest } from '../src/build-app.js';
import { locateFragments } from '../src/fragments.js';
import { hashManifest } from '@spinajs/manifest';

const OUT_DIR = 'test/fixtures/.tmp-out';
// Built @spinajs/* dependencies carry fragments too; these tests pin only the fixture packages.
const own = <T extends { id: string }>(items: T[]): T[] => items.filter((i) => /^(app|pkg)-basic:/.test(i.id));
const ownPackage = <T extends { name: string }>(items: T[]): T[] => items.filter((i) => i.name === 'pkg-basic');
const APP = { tsconfig: 'test/fixtures/app-basic/tsconfig.json', appRoot: 'test/fixtures/app-basic', out: `${OUT_DIR}/app.manifest.json` };

describe('buildAppManifest', () => {
  before(async () => {
    mkdirSync(OUT_DIR, { recursive: true });
    const fragment = await analyzePackage({ tsconfig: 'test/fixtures/pkg-basic/tsconfig.json', packageRoot: 'test/fixtures/pkg-basic' });
    mkdirSync('test/fixtures/pkg-basic/lib', { recursive: true });
    writeFileSync('test/fixtures/pkg-basic/lib/manifest.fragment.json', JSON.stringify(fragment));
  });

  after(() => {
    rmSync(OUT_DIR, { recursive: true, force: true });
  });

  it('locates dependency fragments through package.json#spinajs.manifest', async () => {
    const found = ownPackage(await locateFragments('test/fixtures/app-basic'));
    expect(found.map((f) => [f.name, f.version, f.entry])).to.deep.equal([['pkg-basic', '1.0.0', 'lib/index.js']]);
    expect(found[0].fragment.replaceAll('\\', '/')).to.match(/pkg-basic\/lib\/manifest\.fragment\.json$/);
  });

  it('merges app and dependency fragments and writes the manifest', async () => {
    const { manifest, written } = await buildAppManifest(APP);
    expect(manifest.app).to.deep.include({ name: 'app-basic', version: '0.1.0', outDir: 'lib' });
    expect(ownPackage(manifest.packages).map((p) => [p.name, p.outDir])).to.deep.equal([['pkg-basic', 'lib']]);
    expect(ownPackage(manifest.packages)[0].configFiles).to.deep.equal(['config/basic.js', 'config/basic.production.js', 'config/nested/extra.js']);
    expect(own(manifest.controllers).map((c) => c.id)).to.deep.equal(['pkg-basic:UsersController', 'app-basic:HealthController', 'app-basic:ArticlesController', 'app-basic:UsersController']);
    const health = manifest.controllers.find((c) => c.id === 'app-basic:HealthController');
    expect(health?.routes[0].fullPath).to.equal('/health/get');
    expect(ownPackage(manifest.packages)[0].fragment).to.equal('node_modules/pkg-basic/lib/manifest.fragment.json');
    expect(manifest.hash).to.match(/^[0-9a-f]{64}$/);
    expect((JSON.parse(readFileSync(written, 'utf8')) as { hash: string }).hash).to.equal(manifest.hash);
  });

  it('merges real @spinajs/* dependency fragments under logical node_modules paths', async function () {
    const located = (await locateFragments('test/fixtures/app-basic')).filter((f) => f.name.startsWith('@spinajs/'));
    if (located.length === 0) this.skip(); // dependencies not built in this checkout
    const { manifest } = await buildAppManifest(APP);
    const merged = manifest.packages.filter((p) => p.name.startsWith('@spinajs/'));
    expect(merged.map((p) => p.name).sort()).to.deep.equal(located.map((f) => f.name).sort());
    for (const p of merged) expect(p.fragment).to.equal(`node_modules/${p.name}/lib/manifest.fragment.json`);
  });

  it('every body and query param and every non-void response has a schema in the manifest', async () => {
    const { manifest } = await buildAppManifest(APP);
    const routes = own(manifest.controllers).flatMap((controller) => controller.routes);
    expect(routes.length).to.be.greaterThan(0);
    for (const route of routes) {
      for (const param of route.params.filter((p) => p.kind === 'FromBody' || p.kind === 'FromQuery')) {
        const id = param.runtimeType.schema;
        expect(id, `${route.handler}:${param.name}`).to.be.a('string');
        expect(manifest.schemas).to.have.property(id!);
      }
      if (!['void', 'Ok', 'Json', 'Created'].includes(route.returnType.text)) {
        expect(route.returnType.schema, route.handler).to.be.a('string');
        expect(manifest.schemas).to.have.property(route.returnType.schema!);
      }
    }
  });

  it('omits the app schemas when derivation is off', async () => {
    const { manifest } = await buildAppManifest({ ...APP, schemaDerivation: false });
    const typeRefs = manifest.controllers.filter((c) => c.id.startsWith('app-basic:')).flatMap((c) => c.routes.map((r) => r.returnType));
    expect(typeRefs).to.not.be.empty;
    expect(typeRefs.every((t) => t.schema === undefined)).to.be.true;
    expect(manifest.schemaDerivation).to.equal(false);
  });

  it('records nothing about derivation when it is on', async () => {
    const { manifest } = await buildAppManifest(APP);
    expect(manifest).to.not.have.property('schemaDerivation');
    expect(manifest).to.not.have.property('globalRouteMiddlewares');
    expect(manifest).to.not.have.property('tenancyDefaults');
  });

  it('records the http.routes.middlewares of the configuration it was given', async () => {
    const { manifest } = await buildAppManifest({ ...APP, schemaDerivation: false, globalRouteMiddlewares: ['RouteTiming', { service: 'Audit', options: [1] }] });
    expect(manifest.globalRouteMiddlewares).to.deep.equal([{ type: 'RouteTiming' }, { type: 'Audit', withOptions: true }]);
  });

  it('records isolation, column and rls of the tenancy.orm it was given, only with their own types', async () => {
    const { manifest } = await buildAppManifest({ ...APP, schemaDerivation: false, tenancyOrm: { isolation: 'schema', column: false, rls: 'yes', rlsBypassRole: 'bypass' } });
    expect(manifest.tenancyDefaults).to.deep.equal({ isolation: 'schema', column: false });
  });

  it('records no tenancy defaults when every value of tenancy.orm has the wrong type', async () => {
    const { manifest } = await buildAppManifest({ ...APP, schemaDerivation: false, tenancyOrm: { isolation: 'tenant', column: true } });
    expect(manifest).to.not.have.property('tenancyDefaults');
  });

  it('merges the app and its dependency fragments without a schema $id collision', async () => {
    const { manifest } = await buildAppManifest(APP);
    expect(manifest.diagnostics.filter((d) => d.severity === 'error')).to.deep.equal([]);
    const owners = manifest.configModules.filter((c) => c.module === 'hooks');
    expect(owners.length).to.be.at.most(1);
  });

  it('merges the authz sections and says the policy IR is not in the manifest when the build was given none', async () => {
    const { manifest } = await buildAppManifest(APP);
    expect(manifest.authz?.entryPoints.map((e) => e.id)).to.include.members(['GET /health/get', 'GET /users/list']);
    expect(manifest.authz).to.not.have.property('ir');
    expect(manifest.diagnostics.filter((d) => d.code === 'AUTHZ010')).to.deep.equal([{ code: 'AUTHZ010', severity: 'info', message: 'policy IR not in manifest: run `spinajs authz:compile` and commit authz.ir.json' }]);
  });

  it('records the policy IR and its hash in the authz section, under the manifest hash', async () => {
    const policy = { ir: '{"version":1}', policyHash: 'a'.repeat(64) };
    const { manifest } = await buildAppManifest({ ...APP, policy });
    expect(manifest.authz).to.include(policy);
    expect(manifest.diagnostics.filter((d) => d.code.startsWith('AUTHZ01'))).to.deep.equal([]);
    expect(manifest.hash).to.equal(hashManifest(manifest));
    expect(manifest.hash).to.not.equal(hashManifest({ ...manifest, authz: { ...manifest.authz!, policyHash: 'b'.repeat(64) } }));
  });

  it('reports a policy file it cannot use as AUTHZ011 and leaves the section without it', async () => {
    const { manifest } = await buildAppManifest({ ...APP, policy: { problem: 'not valid JSON' } });
    expect(manifest.authz).to.not.have.property('ir');
    expect(manifest.authz).to.not.have.property('policyHash');
    expect(manifest.diagnostics.filter((d) => d.code.startsWith('AUTHZ01'))).to.deep.equal([{ code: 'AUTHZ011', severity: 'warning', message: 'authz.ir.json is not in the manifest: not valid JSON' }]);
  });

  it('names the policy file the build was pointed at in AUTHZ010 and AUTHZ011', async () => {
    const policyFile = 'policies/prod.ir.json';
    const missing = (await buildAppManifest({ ...APP, policyFile })).manifest;
    expect(missing.diagnostics.filter((d) => d.code.startsWith('AUTHZ01'))).to.deep.equal([{ code: 'AUTHZ010', severity: 'info', message: 'policy IR not in manifest: run `spinajs authz:compile` and commit policies/prod.ir.json' }]);
    const unusable = (await buildAppManifest({ ...APP, policyFile, policy: { problem: 'not a policy IR' } })).manifest;
    expect(unusable.diagnostics.filter((d) => d.code.startsWith('AUTHZ01'))).to.deep.equal([{ code: 'AUTHZ011', severity: 'warning', message: 'policies/prod.ir.json is not in the manifest: not a policy IR' }]);
  }).timeout(180_000);

  it('records the compiler version that built it, outside the hash', async () => {
    const { manifest } = await buildAppManifest(APP);
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    expect(manifest.compilerVersion).to.equal(version);
    expect(hashManifest({ ...manifest, compilerVersion: '0.0.0' })).to.equal(manifest.hash);
  });

  it('is deterministic across runs except generatedAt', async () => {
    const a = (await buildAppManifest(APP)).manifest;
    const b = (await buildAppManifest(APP)).manifest;
    expect({ ...a, generatedAt: '' }).to.deep.equal({ ...b, generatedAt: '' });
    expect(a.hash).to.equal(b.hash);
  }).timeout(180_000);

  it('lists the config files of a package the app reaches only transitively', async () => {
    const dir = 'test/fixtures/.tmp-transitive/app-basic';
    rmSync('test/fixtures/.tmp-transitive', { recursive: true, force: true });
    for (const f of ['src', 'tsconfig.json']) cpSync(`test/fixtures/app-basic/${f}`, `${dir}/${f}`, { recursive: true });
    const pkg = JSON.parse(readFileSync('test/fixtures/app-basic/package.json', 'utf8')) as { dependencies: Record<string, string> };
    delete pkg.dependencies['pkg-basic'];
    writeFileSync(`${dir}/package.json`, JSON.stringify({ ...pkg, dependencies: { ...pkg.dependencies, 'pkg-wrapper': '1.0.0' } }));
    mkdirSync(`${dir}/node_modules/pkg-wrapper`, { recursive: true });
    writeFileSync(`${dir}/node_modules/pkg-wrapper/package.json`, JSON.stringify({ name: 'pkg-wrapper', version: '1.0.0', dependencies: { 'pkg-basic': '1.0.0' } }));
    symlinkSync(resolve('test/fixtures/pkg-basic'), resolve(dir, 'node_modules/pkg-basic'), 'junction');
    try {
      const { manifest } = await buildAppManifest({ tsconfig: `${dir}/tsconfig.json`, appRoot: dir, out: `${dir}/app.manifest.json` });
      expect(manifest.packages.map((p) => p.name)).to.not.include('pkg-wrapper');
      expect(ownPackage(manifest.packages).map((p) => [p.fragment, p.configFiles])).to.deep.equal([
        ['node_modules/pkg-basic/lib/manifest.fragment.json', ['config/basic.js', 'config/basic.production.js', 'config/nested/extra.js']],
      ]);
    } finally {
      rmSync('test/fixtures/.tmp-transitive', { recursive: true, force: true });
    }
  });

  it('hashes identically for copies of the app in different directories', async () => {
    const dirs = ['test/fixtures/.tmp-a/app-basic', 'test/fixtures/.tmp-b/app-basic'];
    const hashes: string[] = [];
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(resolve(dir, 'node_modules'), { recursive: true });
      for (const f of ['src', 'package.json', 'tsconfig.json']) cpSync(`test/fixtures/app-basic/${f}`, `${dir}/${f}`, { recursive: true });
      symlinkSync(resolve('test/fixtures/pkg-basic'), resolve(dir, 'node_modules/pkg-basic'), 'junction');
      const { manifest } = await buildAppManifest({ tsconfig: `${dir}/tsconfig.json`, appRoot: dir, out: `${dir}/app.manifest.json` });
      expect(ownPackage(manifest.packages)[0].fragment).to.equal('node_modules/pkg-basic/lib/manifest.fragment.json');
      hashes.push(manifest.hash);
    }
    rmSync('test/fixtures/.tmp-a', { recursive: true, force: true });
    rmSync('test/fixtures/.tmp-b', { recursive: true, force: true });
    expect(hashes[0]).to.equal(hashes[1]);
  }).timeout(180_000);
});
