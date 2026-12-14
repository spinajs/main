import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DI } from '@spinajs/di';
import { MANIFEST, MANIFEST_SETTINGS } from '@spinajs/configuration';
import { Intl } from '@spinajs/intl';
import { analyzePackage } from '@spinajs/compiler';
import { hashManifest, type Manifest } from '@spinajs/manifest';
import { testManifest, type TestApp } from '@spinajs/testing';

import { dir, httpApp, req } from './common.js';
import { BaseController, ControllerSource, Controllers, FilesystemControllerSource, HttpServer, ManifestControllerSource } from '../src/index.js';
import { OptionalUnionScalarController } from './optional-union-scalar/src/controllers.js';

const FIXTURE = dir('optional-union-scalar');
const MANIFEST_DIR = mkdtempSync(join(tmpdir(), 'optional-union-scalar-'));

async function fixtureManifest(): Promise<Manifest> {
  const fragment = await analyzePackage({ tsconfig: join(FIXTURE, 'tsconfig.json'), packageRoot: FIXTURE });
  return testManifest({ app: { name: fragment.package.name, version: fragment.package.version, root: FIXTURE, outDir: 'src' }, controllers: fragment.controllers, schemas: fragment.schemas });
}

/** Boots the fixture controller on loopback, with the manifest in require mode when one is given. */
async function boot(manifest?: Manifest): Promise<TestApp> {
  const saved = { SPINAJS_MANIFEST: process.env.SPINAJS_MANIFEST, SPINAJS_MANIFEST_MODE: process.env.SPINAJS_MANIFEST_MODE };
  if (manifest) {
    const file = join(MANIFEST_DIR, 'require.json');
    writeFileSync(file, JSON.stringify({ ...manifest, hash: hashManifest(manifest) }));
    process.env.SPINAJS_MANIFEST = file;
    process.env.SPINAJS_MANIFEST_MODE = 'require';
  }
  try {
    const app = await httpApp({
      register: (c) => {
        c.unregister(ControllerSource, FilesystemControllerSource);
        c.unregister(ControllerSource, ManifestControllerSource);
        c.register(OptionalUnionScalarController).as(BaseController);
      },
      resolve: [Intl, Controllers],
    });
    const server = await app.resolve(HttpServer);
    await new Promise<void>((resolve) => server.Server.listen(0, '127.0.0.1', resolve));
    expect((server.Server.address() as AddressInfo).address, 'the test server binds loopback only').to.eq('127.0.0.1');
    return app;
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function shutdown(app: TestApp | undefined): Promise<void> {
  if (!app) return;
  const server = await app.resolve(HttpServer);
  server.Server.closeAllConnections();
  await new Promise<void>((resolve) => server.Server.close(() => resolve()));
  await app.dispose();
  DI.uncache(MANIFEST.key);
  DI.uncache(MANIFEST_SETTINGS.key);
}

interface Received {
  value: unknown;
  type: string;
}

async function received(path: string, header?: string): Promise<Received> {
  const pending = req().get(`optional-union-scalar/${path}`).set('Accept', 'application/json');
  const res = await (header === undefined ? pending : pending.set('last-event-id', header));
  expect(res.status, res.text).to.eq(200);
  return res.body as Received;
}

function explicitSchemaCases(): void {
  it('keeps a header that looks like a number a string when its schema says string', async () => {
    expect(await received('header', '101')).to.deep.eq({ value: '101', type: 'string' });
  });

  it('reads a query text that is not JSON when its schema says string', async () => {
    expect(await received('text?q=hello')).to.deep.eq({ value: 'hello', type: 'string' });
    expect(await received('text?q=101')).to.deep.eq({ value: '101', type: 'string' });
    expect(await received('text?q=null')).to.deep.eq({ value: 'null', type: 'string' });
  });

  it('reads an integer and a boolean schema as their scalars', async () => {
    expect(await received('count?n=5')).to.deep.eq({ value: 5, type: 'number' });
    expect(await received('flag?on=true')).to.deep.eq({ value: true, type: 'boolean' });
  });

  it('hands undefined on for an absent value', async () => {
    expect(await received('header')).to.deep.eq({ value: 'undefined', type: 'undefined' });
    expect(await received('text')).to.deep.eq({ value: 'undefined', type: 'undefined' });
    expect(await received('count')).to.deep.eq({ value: 'undefined', type: 'undefined' });
    expect(await received('flag')).to.deep.eq({ value: 'undefined', type: 'undefined' });
    expect(await received('order')).to.deep.eq({ value: 'undefined', type: 'undefined' });
  });

  it('hands null on for a type that admits it', async () => {
    const res = await req().post('optional-union-scalar/nullable').send({ n: null, note: 'x' }).set('Accept', 'application/json');
    expect(res.status, res.text).to.eq(200);
    expect(res.body).to.deep.eq({ n: null, type: 'object', note: 'x' });
  });

  it('reads an explicit string enum as a string', async () => {
    expect(await received('order?s=asc')).to.deep.eq({ value: 'asc', type: 'string' });
    const res = await req().get('optional-union-scalar/order?s=x').set('Accept', 'application/json');
    expect(res.status, res.text).to.eq(400);
  });

  it('still checks the value against the schema', async () => {
    const res = await req().get('optional-union-scalar/header').set('last-event-id', 'abc').set('Accept', 'application/json');
    expect(res.status, res.text).to.eq(400);
  });

  it('still parses an object argument as JSON', async () => {
    expect(await received(`raw?raw=${encodeURIComponent('{"a":1}')}`)).to.deep.eq({ value: { a: 1 }, type: 'object' });
  });
}

describe('an optional scalar argument TypeScript records as Object', function () {
  this.timeout(60000);

  let manifest: Manifest;

  before(async () => {
    manifest = await fixtureManifest();
  });

  after(() => {
    rmSync(MANIFEST_DIR, { recursive: true, force: true });
  });

  describe('with a manifest', () => {
    let app: TestApp | undefined;

    before(async () => {
      app = await boot(manifest);
    });

    after(async () => {
      await shutdown(app);
    });

    explicitSchemaCases();

    it('reads an argument without a schema as the scalar the manifest names', async () => {
      expect(await received('derivedText?q=hello')).to.deep.eq({ value: 'hello', type: 'string' });
      expect(await received('derivedText?q=101')).to.deep.eq({ value: '101', type: 'string' });
      expect(await received('derivedCount?n=5')).to.deep.eq({ value: 5, type: 'number' });
      expect(await received('derivedText')).to.deep.eq({ value: 'undefined', type: 'undefined' });
    });

    it('reads a literal union as the scalar of its values', async () => {
      expect(await received('sort?s=asc')).to.deep.eq({ value: 'asc', type: 'string' });
      const res = await req().get('optional-union-scalar/sort?s=x').set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(400);
    });

    it('applies the default maxLength of `x?: string` without an explicit schema', async () => {
      expect(await received(`derivedText?q=${'a'.repeat(512)}`)).to.deep.eq({ value: 'a'.repeat(512), type: 'string' });
      const res = await req().get(`optional-union-scalar/derivedText?q=${'a'.repeat(513)}`).set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(400);
    });

    it('leaves a well-known type ( x-spinajs-type ) to the JSON path, not the string scalar', async () => {
      expect(await received('big?n=12')).to.deep.eq({ value: 12, type: 'number' });
    });
  });

  describe('without a manifest, booted after the one with it', () => {
    let app: TestApp | undefined;

    before(async () => {
      app = await boot();
    });

    after(async () => {
      await shutdown(app);
    });

    explicitSchemaCases();

    it('parses an argument without a schema as JSON: nothing names its type', async () => {
      expect(await received('derivedText?q=101')).to.deep.eq({ value: 101, type: 'number' });
      const res = await req().get('optional-union-scalar/derivedText?q=hello').set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(400);
    });
  });
});
