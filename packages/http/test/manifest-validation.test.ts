import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DI } from '@spinajs/di';
import { MANIFEST, MANIFEST_SETTINGS } from '@spinajs/configuration';
import { Intl } from '@spinajs/intl';
import { FrameworkLogger } from '@spinajs/log';
import { analyzePackage } from '@spinajs/compiler';
import { hashManifest, type Manifest, type ManifestMode } from '@spinajs/manifest';
import { testManifest } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { dir, httpApp, req } from './common.js';
import * as httpExports from '../src/index.js';
import { BaseController, ControllerSource, Controllers, FilesystemControllerSource, HttpServer } from '../src/index.js';
import { ManifestValidationController } from './manifest-validation/src/controllers.js';

const FIXTURE = dir('manifest-validation');
// Where it exists, it lists the fixture through the manifest next to the controller registered below.
const ManifestControllerSource = (httpExports as Record<string, unknown>).ManifestControllerSource as typeof FilesystemControllerSource | undefined;
const MANIFEST_DIR = mkdtempSync(join(tmpdir(), 'manifest-validation-'));

async function fixtureManifest(): Promise<Manifest> {
  const fragment = await analyzePackage({ tsconfig: join(FIXTURE, 'tsconfig.json'), packageRoot: FIXTURE });
  return testManifest({ app: { name: fragment.package.name, version: fragment.package.version, root: FIXTURE, outDir: 'src' }, controllers: fragment.controllers, schemas: fragment.schemas });
}

/** The app's configuration source decides the switch from the environment, as in production. */
async function boot(manifest?: Manifest, mode: ManifestMode = 'prefer'): Promise<TestApp> {
  const saved = { SPINAJS_MANIFEST: process.env.SPINAJS_MANIFEST, SPINAJS_MANIFEST_MODE: process.env.SPINAJS_MANIFEST_MODE };
  if (manifest) {
    const file = join(MANIFEST_DIR, `${mode}-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify({ ...manifest, hash: hashManifest(manifest) }));
    process.env.SPINAJS_MANIFEST = file;
    process.env.SPINAJS_MANIFEST_MODE = mode;
  }

  try {
    const app = await httpApp({
      register: (c) => {
        // Discovery is not under test: the manifest lists src/controllers.ts, which reflection would import as a .js file.
        c.unregister(ControllerSource, FilesystemControllerSource);
        if (ManifestControllerSource) c.unregister(ControllerSource, ManifestControllerSource);
        c.register(ManifestValidationController).as(BaseController);
      },
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();
    return app;
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const post = (handler: string, body: object) => req().post(`manifest-validation/${handler}`).send(body);
const get = (path: string) => req().get(`manifest-validation/${path}`);

describe('request validation from the manifest', function () {
  this.timeout(60000);

  let manifest: Manifest;

  before(async () => {
    manifest = await fixtureManifest();
  });

  after(() => {
    rmSync(MANIFEST_DIR, { recursive: true, force: true });
    // A later app built without the configuration source would read this suite's decision from root.
    DI.uncache(MANIFEST.key);
    DI.uncache(MANIFEST_SETTINGS.key);
  });

  describe('prefer mode', () => {
    let app: TestApp;

    before(async () => {
      app = await boot(manifest);
    });

    after(async () => {
      await app.dispose();
    });

    it('accepts a body DTO without @Schema that matches its derived schema', async () => {
      const res = await post('create', { name: 'a', count: 1, tags: ['x'] });
      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.equal({ name: 'a', count: 1 });
    });

    it('answers 400 problem+json for a wrong type and never echoes the input', async () => {
      const res = await post('create', { name: 'a', count: 'hunter2-secret' });
      expect(res.status).to.eq(400);
      expect(res.type).to.eq('application/problem+json');
      expect((res.body as { errors: Array<{ instancePath: string }> }).errors.map((e) => e.instancePath)).to.deep.equal(['/count']);
      expect(res.text).to.not.include('hunter2-secret');
    });

    describe('which argument an error belongs to', () => {
      const located = (res: { body: unknown }) => (res.body as { errors: Array<Record<string, unknown>> }).errors.map(({ instancePath, in: where, name }) => ({ instancePath, in: where, ...(name !== undefined ? { name } : {}) }));

      it('names the location only for a whole body', async () => {
        expect(located(await post('create', { name: 'a', count: 'x' }))).to.deep.equal([{ instancePath: '/count', in: 'body' }]);
      });

      it('names the argument of two body arguments, whose errors are relative to each', async () => {
        expect(located(await post('pair', { first: { name: 'a' }, second: { count: 'x' } }))).to.deep.equal([{ instancePath: '/count', in: 'body', name: 'second' }]);
        expect(located(await post('pair', { first: { name: 1 }, second: { count: 1 } }))).to.deep.equal([{ instancePath: '/name', in: 'body', name: 'first' }]);
      });

      it('names the location only for body fields, which the manifest records as a whole body', async () => {
        expect(located(await post('assignFields', { name: 'a', count: 'x' }))).to.deep.equal([{ instancePath: '/count', in: 'body' }]);
      });

      it('names a single query argument, and only the location of a whole query', async () => {
        expect(located(await get('sorted?sort=up'))).to.deep.equal([{ instancePath: '', in: 'query', name: 'sort' }]);
        expect(located(await get('search?page=abc'))).to.deep.equal([{ instancePath: '/page', in: 'query' }]);
      });
    });

    it('does not coerce a JSON body', async () => {
      expect((await post('create', { name: 'a', count: '2' })).status).to.eq(400);
      expect((await post('create', { name: 'a', count: 2, tags: [1] })).status).to.eq(400);
    });

    it('lets the root of a whole body carry keys other readers take, but closes a single body field', async () => {
      expect((await post('create', { name: 'a', count: 2, reauthPassword: 'x' })).status).to.eq(200);
      expect((await post('pair', { first: { name: 'a' }, second: { count: 1 } })).status).to.eq(200);
      expect((await post('pair', { first: { name: 'a', admin: true }, second: { count: 1 } })).status).to.eq(400);
    });

    it('hands the DTO and a model hydrated from it only the declared root keys, and leaves them on the raw body', async () => {
      const res = await post('assign', { name: 'a', count: 2, admin: true, reauthPassword: 'pw' });
      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.equal({ dto: ['name', 'count'], model: ['name', 'count'], reauthPassword: 'pw' });

      const fields = await post('assignFields', { name: 'a', count: 2, admin: true, reauthPassword: 'pw' });
      expect(fields.status, fields.text).to.eq(200);
      expect(fields.body).to.deep.equal({ dto: ['name', 'count'], reauthPassword: 'pw' });
    });

    it('validates an intersection of closed objects as one object', async () => {
      expect((await post('both', { name: 'a', count: 1 })).status).to.eq(200);
      expect((await post('both', { name: 'a' })).status).to.eq(400);
    });

    it('accepts any string for a type that lists known names and allows others', async () => {
      const other = await post('principal', { type: 'device', id: '1' });
      expect(other.status, other.text).to.eq(200);
      expect(other.body).to.deep.equal({ type: 'device' });
      expect((await post('principal', { type: 'user', id: '1' })).status).to.eq(200);
      expect((await post('principal', { type: 1, id: '1' })).status).to.eq(400);
    });

    it('does not reject what a partial explicit schema of a nested class lets through', async () => {
      const res = await post('envelope', { item: { name: 'a', extra: true } });
      expect(res.status, res.text).to.eq(200);
    });

    it('lets the runtime Standard Schema decide over the derived class shape', async () => {
      expect((await post('standard', { name: 'a' })).status).to.eq(200);
      expect((await post('standard', { name: 1 })).status).to.eq(400);
    });

    it('does not check a nested Standard Schema class against its closed derived shape', async () => {
      const res = await post('standardEnvelope', { item: { name: 'a', extra: true } });
      expect(res.status, res.text).to.eq(200);
    });

    it('coerces a whole query DTO to its derived types and ignores keys of other arguments', async () => {
      const res = await get('search?page=2&exact=true&debug=1');
      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.equal({ page: 2, pageType: 'number', exact: true });
      expect((await get('search?page=two')).status).to.eq(400);
    });

    it('checks a scalar query value against its derived literal union', async () => {
      expect((await get('sorted?sort=asc&limit=5')).body).to.deep.equal({ sort: 'asc', limit: 5 });
      expect((await get('sorted?sort=up')).status).to.eq(400);
    });
  });

  describe('explicit @Schema precedence', () => {
    let app: TestApp;

    before(async () => {
      // A manifest that disagrees with the runtime @Schema: the runtime one must win.
      const stricter = structuredClone(manifest);
      (stricter.schemas['manifest-validation.loose-item'] as { required: string[] }).required = ['name', 'count', 'phone'];
      app = await boot(stricter);
    });

    after(async () => {
      await app.dispose();
    });

    it('validates with the runtime @Schema, not the manifest schema', async () => {
      expect((await post('loose', { name: 'a' })).status).to.eq(200);
      expect((await post('loose', {})).status).to.eq(400);
    });
  });

  describe('a derived schema that cannot compile', () => {
    const broken = () => {
      const copy = structuredClone(manifest);
      (copy.schemas['spinajs/manifest-validation-fixture/CreateItem'] as { properties: Record<string, unknown> }).properties.name = { $ref: 'spinajs/elsewhere/Missing' };
      return copy;
    };

    it('fails the boot in require mode', async () => {
      const error = await boot(broken(), 'require').then(
        async (app) => {
          await app.dispose();
          return undefined;
        },
        (e: unknown) => e as Error,
      );
      expect(error?.message).to.match(/item of ManifestValidationController::create cannot be validated: schema .*CreateItem has an unresolved \$ref spinajs\/elsewhere\/Missing/);
    });

    it('does not compile it for an argument whose class has an explicit @Schema', async () => {
      const copy = structuredClone(manifest);
      (copy.schemas['manifest-validation.loose-item'] as { properties: Record<string, unknown> }).properties.name = { $ref: 'spinajs/elsewhere/Missing' };
      const app = await boot(copy, 'require');
      try {
        expect((await post('loose', { name: 'a' })).status).to.eq(200);
      } finally {
        await app.dispose();
      }
    });

    it('does not compile it for an argument with a route schema or a hydrator', async () => {
      const copy = structuredClone(manifest);
      for (const id of ['spinajs/manifest-validation-fixture/RouteSchemaItem', 'spinajs/manifest-validation-fixture/HydratedItem']) {
        (copy.schemas[id] as { properties: Record<string, unknown> }).properties.name = { $ref: 'spinajs/elsewhere/Missing' };
      }
      const app = await boot(copy, 'require');
      try {
        expect((await post('routeSchema', { name: 'a' })).status).to.eq(200);
        expect((await post('routeSchema', {})).status).to.eq(400);
        expect((await post('hydrated', { name: 'a' })).body).to.deep.equal({ name: 'a' });
      } finally {
        await app.dispose();
      }
    });

    it('leaves that argument unchecked in prefer mode', async () => {
      const app = await boot(broken());
      try {
        expect((await post('create', { name: 'a', count: 'x' })).status).to.eq(200);
        expect((await post('both', { name: 'a' })).status).to.eq(400);
      } finally {
        await app.dispose();
      }
    });
  });

  describe('a manifest schema Ajv refuses', () => {
    const CREATE_ITEM = 'spinajs/manifest-validation-fixture/CreateItem';
    const refused = () => {
      const copy = structuredClone(manifest);
      (copy.schemas[CREATE_ITEM] as { properties: Record<string, unknown> }).properties.count = { type: 'strin' };
      copy.schemas['spinajs/elsewhere/Modern'] = { $id: 'spinajs/elsewhere/Modern', $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object' };
      return copy;
    };

    it('fails a require boot naming the argument and the schema, without Ajv text', async () => {
      const error = await boot(refused(), 'require').then(
        async (app) => {
          await app.dispose();
          return undefined;
        },
        (e: unknown) => e as Error,
      );
      expect(error?.message).to.include(`argument item of ManifestValidationController::create cannot be validated: schema ${CREATE_ITEM} is not a valid JSON Schema`);
      expect(error?.message).to.not.match(/data\/|must be|schema is invalid/);
    });

    // An argument left unchecked is an error to see, not a warning, though prefer still boots.
    it('in prefer, logs an error naming the schema and still validates the arguments whose schemas are valid', async () => {
      const error = sinon.spy(FrameworkLogger.prototype, 'error');
      const warn = sinon.spy(FrameworkLogger.prototype, 'warn');
      let app: TestApp | undefined;
      try {
        app = await boot(refused());
        const problemsOf = (spy: sinon.SinonSpy) => spy.getCalls().map((call) => (call.args[0] as { problem?: string }).problem ?? '').filter((p) => p.includes(`schema ${CREATE_ITEM} is not a valid JSON Schema`));
        expect(problemsOf(error)).to.not.be.empty;
        expect(problemsOf(warn)).to.be.empty;
        expect((await post('create', { name: 'a', count: 'x' })).status).to.eq(200);
        expect((await post('both', { name: 'a' })).status).to.eq(400);
        expect((await get('search?page=two')).status).to.eq(400);
      } finally {
        error.restore();
        warn.restore();
        await app?.dispose();
      }
    });
  });

  for (const [label, mode] of [
    ['off mode', 'off'],
    ['no manifest', undefined],
  ] as const) {
    describe(label, () => {
      let app: TestApp;

      before(async () => {
        app = await boot(mode ? manifest : undefined, mode);
      });

      after(async () => {
        await app.dispose();
      });

      it('passes a body without @Schema through unvalidated, as before', async () => {
        expect((await post('create', { name: 'a', count: 'x' })).status).to.eq(200);
        expect((await get('search?page=two')).status).to.eq(200);
      });
    });
  }
});
