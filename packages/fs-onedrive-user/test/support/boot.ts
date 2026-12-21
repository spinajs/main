import '@spinajs/log';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@microsoft/microsoft-graph-client';
import type { Principal } from '@spinajs/authn/contracts';
import { ProviderTokens } from '@spinajs/authn-oidc';
import { runWithPrincipal } from '@spinajs/authz';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { FsBootstrapper, fsService, getFs } from '@spinajs/fs';
import { fsOneDrive } from '@spinajs/fs-onedrive';
import sinon from 'sinon';
import { fsUserOneDrive } from '../../src/index.js';
import { TestProviderTokens } from './tokens.js';
import { DriveGraph, FakeTenant } from './user-graph.js';

/** Every local file the tests touch lives here. */
export const SANDBOX = mkdtempSync(join(tmpdir(), 'spinajs-fs-onedrive-user-'));
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

/** Waits milliseconds where the provider waits seconds. */
@Injectable('fs')
@PerInstanceCheck()
export class fsFastUserOneDrive extends fsUserOneDrive {
  protected override readonly RetryDelay: number = 1;
  protected override readonly CopyPollInterval: number = 1;
}

/** The application's drive, with a token that needs no login at Microsoft. */
@Injectable('fs')
@PerInstanceCheck()
export class fsTestAppOneDrive extends fsOneDrive {
  protected override createClient(): Client {
    return Client.initWithMiddleware({ authProvider: { getAccessToken: async () => 'app-token' }, ...this.graphHost() });
  }
}

const app = { service: 'fsTestAppOneDrive', tenantId: 'tenant', clientId: 'client', clientSecret: 'secret', debug: false };

class TestConfiguration extends FrameworkConfiguration {
  protected override loadSources(): void {
    this.Sources = [];
  }

  public override async resolve(): Promise<void> {
    await super.resolve();
    this.Config = {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      fs: {
        defaultProvider: 'fs-sandbox',
        providers: [
          { service: 'fsNative', name: 'fs-sandbox', basePath: SANDBOX },
          { service: 'fsTemp', name: 'fs-temp', provider: 'fs-sandbox' },
          // A low limit, so small test files go through upload sessions.
          { service: 'fsFastUserOneDrive', name: 'my-files', oidcProvider: 'corp', simpleUploadLimit: 16, uploadFragmentSize: 327680 },
          { service: 'fsTemp', name: 'wrapped', provider: 'my-files' },
          { ...app, name: 'app-drive', drive: 'drive-app' },
          { ...app, name: 'alice-by-app', drive: 'drive-alice' },
        ],
      },
    };
  }
}

const tokens = new TestProviderTokens();
let booted: Promise<unknown> | undefined;

function boot(): Promise<unknown> {
  booted ??= (async () => {
    DI.resolve(FsBootstrapper).bootstrap();
    DI.register(TestConfiguration).as(Configuration);
    const providerTokens = () => tokens;
    DI.register(providerTokens).as(ProviderTokens);
    await DI.resolve(Configuration);
    await DI.resolve(fsService);
  })();
  return booted;
}

export const user = (id: string, more: Partial<Principal> = {}): Principal => ({ type: 'user', id, authenticated: true, source: 'session', attributes: {}, ...more });
export const as = <T>(who: string | Principal, run: () => Promise<T>): Promise<T> => runWithPrincipal(typeof who === 'string' ? user(who) : who, run);
export const drive = () => getFs('my-files');

export interface World {
  alice: DriveGraph;
  bob: DriveGraph;
  app: DriveGraph;
  tenant: FakeTenant;
  tokens: TestProviderTokens;
}

/** Fresh drives for Alice, Bob and the application before each test; Alice and Bob have granted both scopes. */
export function useWorld(): World {
  const world: World = { alice: new DriveGraph('alice', 1), bob: new DriveGraph('bob', 2), app: new DriveGraph('app', 3), tenant: new FakeTenant([]), tokens };

  before(boot);

  beforeEach(async () => {
    world.alice = new DriveGraph('alice', 1);
    world.bob = new DriveGraph('bob', 2);
    world.app = new DriveGraph('app', 3);
    const tenant = new FakeTenant([world.alice, world.bob, world.app, new DriveGraph('reader', 4)]);
    world.tenant = tenant;
    tokens.reset((token, owner) => tenant.tokens.set(token, owner));
    await tokens.grant('alice');
    await tokens.grant('bob');
    tenant.install();
  });

  afterEach(() => sinon.restore());

  return world;
}
