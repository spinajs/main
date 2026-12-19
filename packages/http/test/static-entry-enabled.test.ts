import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DI } from '@spinajs/di';
import { ConfigVar, Configuration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { Intl } from '@spinajs/intl';
import { InvalidOption } from '@spinajs/exceptions';
import { Log } from '@spinajs/log';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req, TestConfiguration } from './common.js';
import { Controllers, HttpServer } from '../src/index.js';

const root = mkdtempSync(join(tmpdir(), 'static-enabled-'));
const folder = (name: string) => {
  const path = join(root, name);
  mkdirSync(path);
  writeFileSync(join(path, 'file.txt'), name);
  return path;
};

const plain = folder('plain');
const on = folder('on');
const off = folder('off');
const switched = folder('switched');
const unresolved = folder('unresolved');
const shared = folder('shared');
const missing = join(root, 'missing');

// A root hook: it runs whichever group of this file runs, and after both when both do.
after(() => rmSync(root, { recursive: true, force: true }));

let staticEntries: (cfg: Configuration) => object[] = () => [];

/** The test configuration, reloaded through `load()`, so ConfigVars are wrapped as in an app. */
class StaticConfiguration extends TestConfiguration {
  private loaded: IConfigLike = {};

  public async resolve(): Promise<void> {
    await super.resolve();
    this.loaded = { ...this.Config, staticTest: { debug: true }, http: { ...this.get<IConfigLike>('http'), Static: staticEntries(this) } };
    // Only onLoad(): the file sources would bring in the config of every installed package.
    this.Sources = [];
    await this.load();
  }

  protected onLoad(): IConfigLike {
    return this.loaded;
  }
}

// Controllers injects HttpServer, which resolves the server middlewares: both come after the spies.
const staticApp = () => httpApp({ configuration: StaticConfiguration, resolve: [Intl] });

const mountedFolders = (info: sinon.SinonSpy) =>
  info
    .getCalls()
    .map((call) => JSON.stringify(call.args))
    .filter((line) => line.includes('Serving static content'));

describe('http.Static entries with Enabled', function () {
  this.timeout(15000);

  const status = async (path: string) => (await req().get(path).set('Accept', 'application/json').send()).status;
  let app: TestApp;
  let warn: sinon.SinonSpy;
  let info: sinon.SinonSpy;

  before(async () => {
    staticEntries = (cfg) => [
      { Route: '/plain', Path: plain },
      { Route: '/on', Path: on, Enabled: true },
      { Route: '/off', Path: off, Enabled: false },
      { Route: '/switched', Path: switched, Enabled: new ConfigVar(() => cfg.get<boolean>('staticTest.debug')) },
      { Route: '/unresolved', Path: unresolved, Enabled: new ConfigVar(() => undefined) },
      // v4 dedupes by Route and Path: the same pair, disabled first
      { Route: '/shared', Path: shared, Enabled: false },
      { Route: '/shared', Path: shared },
      { Route: '/gone', Path: missing, Enabled: false },
    ];
    app = await staticApp();
    // Changed after the load: the entry must read it when the server mounts, not when the configuration loads.
    app.config.set('staticTest.debug', false);
    const log = DI.resolve(Log, ['http']);
    warn = sinon.spy(log, 'warn');
    info = sinon.spy(log, 'info');
    await app.resolve(Controllers);
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    warn.restore();
    info.restore();
    await app.dispose();
  });

  it('serves an entry without Enabled and one with Enabled: true', async () => {
    expect(await status('plain/file.txt')).to.eq(200);
    expect(await status('on/file.txt')).to.eq(200);
  });

  it('does not serve an entry with Enabled: false', async () => {
    expect(await status('off/file.txt')).to.eq(404);
  });

  it('reads an Enabled ConfigVar when the server mounts', async () => {
    expect(await status('switched/file.txt')).to.eq(404);
  });

  it('serves an entry whose Enabled ConfigVar returns undefined', async () => {
    expect(await status('unresolved/file.txt')).to.eq(200);
  });

  it('a disabled entry does not hide an enabled one with the same Route and Path', async () => {
    expect(await status('shared/file.txt')).to.eq(200);
  });

  it('logs no warning for a disabled entry whose folder is missing', () => {
    // The spied logger is the server's: it reported mounting the other folders.
    expect(mountedFolders(info)).to.not.be.empty;
    const lines = warn.getCalls().map((call) => JSON.stringify(call.args));
    expect(lines.filter((line) => line.includes('missing'))).to.deep.equal([]);
  });
});

describe('http.Static entries with an Enabled that is not a boolean', function () {
  this.timeout(15000);

  /** Resolves the server, which mounts the static folders, and disposes the app again. */
  async function startWith(enabled: unknown, first: object[] = []): Promise<{ error: unknown; mounted: string[] }> {
    staticEntries = () => [...first, { Route: '/strict', Path: on, Enabled: enabled }];
    const app = await staticApp();
    const info = sinon.spy(DI.resolve(Log, ['http']), 'info');
    try {
      await app.resolve(HttpServer);
      return { error: undefined, mounted: mountedFolders(info) };
    } catch (error) {
      return { error, mounted: mountedFolders(info) };
    } finally {
      info.restore();
      await app.dispose();
    }
  }

  for (const [label, value, type] of [
    ["'false'", 'false', 'string'],
    ['0', 0, 'number'],
    ['null', null, 'null'],
    ['a ConfigVar returning a string', new ConfigVar(() => 'false'), 'string'],
  ] as const) {
    it(`stops the start for ${label}`, async () => {
      const { error } = await startWith(value);
      expect(error).to.be.instanceOf(InvalidOption);
      expect(error instanceof Error ? error.message : undefined).to.eq(`http.Static entry /strict: Enabled must be true, false or absent; got ${type}`);
    });
  }

  it('mounts nothing when a bad entry follows a good one', async () => {
    const { error, mounted } = await startWith('yes', [{ Route: '/good', Path: plain }]);
    expect(error).to.be.instanceOf(InvalidOption);
    expect(mounted).to.deep.equal([]);
  });

  it('starts with Enabled absent and mounts both entries', async () => {
    const { error, mounted } = await startWith(undefined, [{ Route: '/good', Path: plain }]);
    expect(error).to.eq(undefined);
    expect(mounted).to.have.length(2);
  });
});
