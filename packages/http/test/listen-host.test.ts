import 'mocha';
import { expect } from 'chai';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Class } from '@spinajs/di';
import { InvalidConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

import { httpApp, TestConfiguration } from './common.js';
import { HttpServer } from '../src/index.js';
import { HTTP_CONFIGURATION_SCHEMA } from '../src/schemas/http.configuration.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

const PIPE_PATH = process.platform === 'win32' ? `\\\\.\\pipe\\spinajs-http-${process.pid}` : join(tmpdir(), `spinajs-http-${process.pid}.sock`);

abstract class ListenConfiguration extends TestConfiguration {
  protected abstract readonly http: Record<string, unknown>;

  public async resolve(): Promise<void> {
    await super.resolve();
    for (const [key, value] of Object.entries(this.http)) _.set(this.Config, ['http', key], value);
  }
}

class DefaultListen extends ListenConfiguration {
  protected readonly http = {};
}

class LoopbackListen extends ListenConfiguration {
  protected readonly http = { host: '127.0.0.1' };
}

class PipeListen extends ListenConfiguration {
  protected readonly http = { port: PIPE_PATH };
}

class PipeWithHostListen extends ListenConfiguration {
  protected readonly http = { port: PIPE_PATH, host: '127.0.0.1' };
}

/** The bound IP address, or the pipe or socket path. */
function listenAddress(server: HttpServer): string | null {
  const address = server.Server.address();
  return typeof address === 'string' || address === null ? address : address.address;
}

describe('HttpServer listen address', function () {
  this.timeout(15000);

  let app: TestApp | undefined;

  async function serverWith(configuration: Class<ListenConfiguration>): Promise<HttpServer> {
    app = await httpApp({ configuration });
    return app.resolve(HttpServer);
  }

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  after(() => {
    if (process.platform !== 'win32') rmSync(PIPE_PATH, { force: true });
  });

  it('listens on every interface when http.host is not set', async () => {
    const server = await serverWith(DefaultListen);
    await server.start();
    expect(['::', '0.0.0.0']).to.include(listenAddress(server));
  });

  it('listens only on http.host', async () => {
    const server = await serverWith(LoopbackListen);
    await server.start();
    expect(listenAddress(server)).to.eq('127.0.0.1');
  });

  it('listens on a named pipe or socket path given in http.port', async () => {
    const server = await serverWith(PipeListen);
    await server.start();
    expect(listenAddress(server)).to.eq(PIPE_PATH);
  });

  it('refuses http.host together with a pipe or socket path', async () => {
    const error = await serverWith(PipeWithHostListen).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect(error instanceof Error ? error.message : '').to.include('http.host');
  });
});

describe('http configuration schema: port and host', () => {
  const SCHEMAS = [HTTP_CONFIGURATION_SCHEMA];
  const bad = (http: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: { http } });
  const boot = async (config: Record<string, unknown>) => (await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config })).config;

  afterEach(disposeTestApps);

  it('refuses a port that is not a number, a path or in range', async () => {
    for (const port of ['abc', 'eighty', 70000, '70000', -1, 80.5, '', ' ', true, false]) {
      expect(await bad({ port }), JSON.stringify(port)).to.include('http.port');
    }
  });

  it('coerces a port given as text, as from an environment variable', async () => {
    const configuration = await boot({ http: { port: '8080' } });
    expect(configuration.get('http.port')).to.eq(8080);
  });

  it('accepts port 0, 65535 and null (a free port)', async () => {
    for (const port of [0, 65535, null]) expect(await bad({ port }), String(port)).to.deep.eq([]);
  });

  it('keeps a Windows pipe path and a Unix socket path as given', async () => {
    for (const port of ['\\\\.\\pipe\\app', '/run/app.sock', './app.sock']) {
      const configuration = await boot({ http: { port } });
      expect(configuration.get('http.port'), port).to.eq(port);
    }
  });

  it('accepts a host and refuses an empty one', async () => {
    expect(await bad({ host: '127.0.0.1' })).to.deep.eq([]);
    expect(await bad({ host: '' })).to.include('http.host');
  });
});
