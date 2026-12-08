import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { DI, type Class } from '@spinajs/di';
import { MANIFEST, MANIFEST_SETTINGS } from '@spinajs/configuration';
import { Intl } from '@spinajs/intl';
import { analyzePackage } from '@spinajs/compiler';
import { hashManifest, type Manifest } from '@spinajs/manifest';
import { testManifest, type TestApp } from '@spinajs/testing';

import { dir, httpApp, req } from './common.js';
import { BaseController, BasePath, CONTROLLED_DESCRIPTOR_SYMBOL, ControllerSource, Controllers, DateTimeHydrator, FilesystemControllerSource, HttpServer, ManifestControllerSource, Ok, ParameterType, Query } from '../src/index.js';
import type { IControllerDescriptor, IRouteParameter } from '../src/index.js';
import { OptionalDateTimeController } from './datetime-optional/src/controllers.js';

const FIXTURE = dir('datetime-optional');
const MANIFEST_DIR = mkdtempSync(join(tmpdir(), 'datetime-optional-'));
const AT: IRouteParameter = { Index: 0, Type: ParameterType.FromQuery, RuntimeType: DateTime, Name: 'at' };

async function fixtureManifest(): Promise<Manifest> {
  const fragment = await analyzePackage({ tsconfig: join(FIXTURE, 'tsconfig.json'), packageRoot: FIXTURE });
  return testManifest({ app: { name: fragment.package.name, version: fragment.package.version, root: FIXTURE, outDir: 'src' }, controllers: fragment.controllers, schemas: fragment.schemas });
}

@BasePath({ config: 'datetime-optional.missing', default: '' })
class UnknownRouteController extends BaseController {
  public noVerb(@Query() a: DateTime | undefined) {
    return new Ok({ a });
  }
}

/** Boots a controller on loopback, with the manifest in require mode when one is given. */
async function boot(manifest?: Manifest, controller: Class<BaseController> = OptionalDateTimeController): Promise<TestApp> {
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
        c.register(controller).as(BaseController);
      },
      resolve: [Intl, Controllers],
    });
    const server = await app.resolve(HttpServer);
    // start() binds every interface; the routes answer their own errors, so listening on loopback is enough.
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

async function received(path: string, header?: string): Promise<unknown> {
  const pending = req().get(`datetime-optional/${path}`).set('Accept', 'application/json');
  const res = await (header === undefined ? pending : pending.set('x-at', header));
  expect(res.status, res.text).to.eq(200);
  return (res.body as { at: unknown }).at;
}

const descriptorParams = (): IRouteParameter[] => [...(Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, OptionalDateTimeController.prototype) as IControllerDescriptor).Routes.values()].flatMap((r) => [...r.Parameters.values()]);

describe('DateTimeHydrator and the manifest required flag', () => {
  it('hands undefined on for an absent argument the manifest declares optional', async () => {
    for (const input of [undefined, null, '', '  ']) {
      expect(await new DateTimeHydrator().hydrate(input, { ...AT, Required: false }), String(input)).to.eq(undefined);
    }
  });

  it('keeps the invalid DateTime for an absent argument that is required, or that no manifest describes', async () => {
    for (const parameter of [{ ...AT, Required: true }, AT]) {
      for (const input of [undefined, null, '', '  ']) {
        const at = await new DateTimeHydrator().hydrate(input, parameter);

        expect(at?.isValid, `${String(input)} with Required ${String(parameter.Required)}`).to.eq(false);
      }
    }
  });

  it('still reads and refuses a value that was sent to an optional argument', async () => {
    const optional = { ...AT, Required: false };

    expect((await new DateTimeHydrator().hydrate('1656367511', optional))?.toMillis()).to.eq(1656367511000);
    await new DateTimeHydrator().hydrate('garbage', optional).then(
      () => expect.fail('expected a refusal'),
      (err: unknown) => expect(err).to.have.property('message', "Argument 'at' is not a valid date"),
    );
  });
});

describe('an absent optional DateTime through a route', function () {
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

    it('reaches the action as undefined for an optional query or header argument', async () => {
      expect(await received('optional')).to.eq('undefined');
      expect(await received('header')).to.eq('undefined');
    });

    it('lets a default value apply', async () => {
      expect(await received('defaulted')).to.eq(60000);
    });

    it('keeps the invalid DateTime for an absent required argument', async () => {
      expect(await received('required')).to.eq('invalid');
      expect(await received('required?at=')).to.eq('invalid');
      expect(await received('required?at=%20%20')).to.eq('invalid');
    });

    it('reads a value sent to an optional argument', async () => {
      expect(await received('optional?at=1656367511')).to.eq(1656367511000);
      expect(await received('header', '1656367511')).to.eq(1656367511000);
    });

    it('reaches the action as undefined for an empty, a blank or a null optional value', async () => {
      expect(await received('optional?at=')).to.eq('undefined');
      expect(await received('optional?at=%20%20')).to.eq('undefined');

      for (const body of [{ note: 'n' }, { at: null, note: 'n' }, { at: '', note: 'n' }]) {
        const res = await req().post('datetime-optional/bodyField').send(body).set('Accept', 'application/json');
        expect(res.status, res.text).to.eq(200);
        expect(res.body, JSON.stringify(body)).to.deep.eq({ at: 'undefined', note: 'n' });
      }

      for (const body of [{}, { other: 1 }, { at: null }]) {
        const res = await req().post('datetime-optional/onlyBody').send(body).set('Accept', 'application/json');
        expect(res.status, res.text).to.eq(200);
        expect(res.body, JSON.stringify(body)).to.deep.eq({ at: 'undefined' });
      }

      const form = await req().post('datetime-optional/form').field('at', '').set('Accept', 'application/json');
      expect(form.status, form.text).to.eq(200);
      expect(form.body).to.deep.eq({ at: 'undefined' });
    });

    it('reads an argument typed DateTime | undefined, which TypeScript records as Object, as a DateTime', async () => {
      expect(descriptorParams().some((p) => p.RuntimeType === Object), 'the fixture route keeps its Object metadata').to.eq(true);
      expect(await received('union?at=2022-06-27T22:05:11.000Z')).to.eq(1656367511000);
      expect(await received('union?at=1656367511')).to.eq(1656367511000);
      expect(await received(`union?at=${encodeURIComponent('Date: Mon, 27 Jun 2022 22:05:11 GMT')}`)).to.eq(1656367511000);
      expect(await received('union')).to.eq('undefined');

      const refused = await req().get('datetime-optional/union?at=true').set('Accept', 'application/json');
      expect(refused.status, refused.text).to.eq(400);
    });

    it('leaves an Object argument the manifest does not name DateTime to JSON', async () => {
      expect(await received(`raw?at=${encodeURIComponent('{"a":1}')}`)).to.deep.eq({ a: 1 });
    });

    it('does not give luxon DateTime to a JS Date | undefined argument, whose schema is also a date-time', async () => {
      const res = await req().get('datetime-optional/jsDate?at=2022-06-27T22:05:11.000Z').set('Accept', 'application/json');
      // as on v4: an Object argument is JSON-parsed
      expect(res.status, res.text).to.eq(400);
      expect((res.body as { detail: string }).detail).to.eq("Argument 'at' is invalid JSON");
    });

    it('leaves an argument typed DateTime | null as it was: null reaches the action', async () => {
      const res = await req().post('datetime-optional/nullable').send({ at: null, note: 'n' }).set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.eq({ at: 'null', note: 'n' });
    });

    it('reads an argument typed DateTime | null | undefined as a DateTime, an explicit null as undefined', async () => {
      const absent = await req().post('datetime-optional/nullableOptional').send({ at: null, note: 'n' }).set('Accept', 'application/json');
      expect(absent.status, absent.text).to.eq(200);
      expect(absent.body).to.deep.eq({ at: 'undefined', note: 'n' });

      const sent = await req().post('datetime-optional/nullableOptional').send({ at: '2022-06-27T22:05:11.000Z', note: 'n' }).set('Accept', 'application/json');
      expect(sent.status, sent.text).to.eq(200);
      expect(sent.body).to.deep.eq({ at: 1656367511000, note: 'n' });
    });

    it('marks the served routes and leaves the class descriptor, which every boot shares, unmarked', async () => {
      const served = [...(await app!.resolve(OptionalDateTimeController)).Routes.values()].map((r) => [String(r.Method), r.Parameters.get(0)?.Required]);

      expect(Object.fromEntries(served)).to.deep.eq({ optional: false, union: false, raw: false, jsDate: false, nullable: true, nullableOptional: false, header: false, defaulted: false, required: true, bodyField: false, onlyBody: false, form: false });
      expect(descriptorParams().every((p) => !Object.hasOwn(p, 'Required'))).to.eq(true);
    });
  });

  // A boot of its own: the global DI holds one app at a time, so it cannot run beside the app above.
  describe('with a manifest, a controller with an unknown route type and a broken configured base path', () => {
    after(() => {
      DI.uncache(MANIFEST.key);
      DI.uncache(MANIFEST_SETTINGS.key);
    });

    it('still reports the unknown route type, before the base path is read', async () => {
      const failure = await boot(manifest, UnknownRouteController).then(
        async (app) => {
          await shutdown(app);
          return undefined;
        },
        (err: unknown) => err as Error,
      );

      expect(failure?.message).to.match(/Unknown route type for UnknownRouteController::noVerb/);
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

    it('keeps the invalid DateTime for an absent argument: optional is not known', async () => {
      for (const path of ['optional', 'header', 'defaulted', 'required']) {
        expect(await received(path), path).to.eq('invalid');
      }
    });
  });
});
