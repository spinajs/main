import '@spinajs/log';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sinon from 'sinon';
import { ClientSecretCredential } from '@azure/identity';
import { DI } from '@spinajs/di';
import { checkOptions, Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { FsBootstrapper, fsService } from '@spinajs/fs';
import { fsOneDrive } from '../../src/index.js';
import './probe.js';
import './dedicated.js';
import { DRIVE_ID, FakeGraph } from './fake-graph.js';

/** Every local file the tests touch lives here. */
export const SANDBOX = mkdtempSync(join(tmpdir(), 'spinajs-fs-onedrive-'));
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

export const GRAPH_ENDPOINT = 'https://graph.microsoft.com/';
export const TOKEN = 'test-token';

const credentials = { tenantId: 'tenant', clientId: 'client', clientSecret: 'secret', debug: false };
export const PROBE_ENTRY = checkOptions(fsOneDrive, { service: 'fsOneDriveProbe', name: 'probe', drive: DRIVE_ID, ...credentials });

class TestConfiguration extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): IConfigLike {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      fs: {
        defaultProvider: 'fs-sandbox',
        onedrive: { aad_endpoint: 'https://login.microsoftonline.com/', graph_endpoint: GRAPH_ENDPOINT },
        providers: [
          { service: 'fsNative', name: 'fs-sandbox', basePath: SANDBOX },
          { service: 'fsTemp', name: 'fs-temp', provider: 'fs-sandbox' },
          // Low limits, so small test files exercise upload sessions.
          { service: 'fsOneDrive', name: 'onedrive', provider: 'fs-temp', drive: DRIVE_ID, simpleUploadLimit: 1024, uploadFragmentSize: 327680, ...credentials },
          { ...PROBE_ENTRY, service: 'fsOneDriveFastProbe', name: 'fast', simpleUploadLimit: 1024, uploadFragmentSize: 327680 },
          { service: 'fsTemp', name: 'wrapped', provider: 'onedrive' },
          { service: 'fsDedicatedProbe', name: 'dedicated', provider: 'fs-sandbox', dedicated: 'onedrive' },
          PROBE_ENTRY,
          { ...PROBE_ENTRY, service: 'fsOneDriveUsGovProbe', name: 'probe-usgov' },
        ],
      },
    };
  }
}

let booted: Promise<unknown> | undefined;

/** Boots DI once per mocha process: every test file shares the providers. */
export function boot(): Promise<unknown> {
  booted ??= (async () => {
    DI.resolve(FsBootstrapper).bootstrap();
    DI.register(TestConfiguration).as(Configuration);
    await DI.resolve(Configuration);
    await DI.resolve(fsService);
  })();
  return booted;
}

/** Installs a fresh fake drive and a token stub before each test; sinon.restore() removes both. */
export function useFakeGraph(): () => FakeGraph {
  let graph: FakeGraph;

  before(boot);

  beforeEach(() => {
    graph = new FakeGraph();
    graph.install();
    sinon.stub(ClientSecretCredential.prototype, 'getToken').callsFake((scopes) => {
      graph.scopes.push(...[scopes].flat());
      return Promise.resolve({ token: TOKEN, expiresOnTimestamp: Date.now() + 3_600_000 });
    });
  });

  afterEach(() => sinon.restore());

  return () => graph;
}
