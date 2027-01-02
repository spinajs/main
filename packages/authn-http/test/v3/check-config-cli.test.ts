import 'mocha';
import { expect } from 'chai';
import type { Constructor, IContainer } from '@spinajs/di';
import type { FrameworkConfiguration } from '@spinajs/configuration';
import { configurationOf, createTestApp, disposeTestApps } from '@spinajs/testing';
import { AuthenticationStrategy } from '@spinajs/authn/contracts';
import { MemorySessionStore, SessionProvider } from '@spinajs/authn-session';
import { FakeIdentityStore, FakeStrategy, MemoryPasswordCredentialStore } from '@spinajs/authn-testing';

import { AuthnCheckConfig } from '../../src/cli/AuthnCheckConfig.js';
import { runNode } from '../support/node-process.js';

// The provider packages are loaded in a child process below; this process keeps its registrations.
class InProcessCheckConfig extends AuthnCheckConfig {
  protected async loadProviders(): Promise<void> {
    return;
  }
}

const STRONG = 'a'.repeat(64);
const PUBLIC_SECRET = '1234adreewD';
// No process of this file loads the package of this store.
const SHARED_STORE = { service: 'DbSessionStore' };

type Values = Record<string, unknown>;

function sound(over: { http?: Values } = {}): Values {
  return {
    http: { cookie: { secret: STRONG }, trustProxy: 1, cors: { origins: ['https://app.example.com'] }, ...over.http },
    authn: {
      strategies: [{ name: 'local', service: 'CheckConfigKitPassword' }],
      session: SHARED_STORE,
      mfa: { steps: [], encryptionKey: { secret: STRONG } },
    },
  };
}

/** A store of an application that reads the options the boot passes to its constructor. */
class OptionsStore extends MemorySessionStore {
  constructor(protected readonly Options: { service: string }) {
    super();
  }

  public async checkConfiguration(): Promise<void> {
    if (this.Options.service !== OptionsStore.name) throw new Error('another store');
  }
}

describe('authn:check-config (CLI)', function () {
  this.timeout(30000);

  const originalExitCode = process.exitCode;
  const savedEnv: Record<string, string | undefined> = {};
  let lines: string[];
  let consoleLog: typeof console.log;

  before(() => {
    for (const k of ['APP_ENV', 'NODE_ENV']) savedEnv[k] = process.env[k];
  });

  beforeEach(() => {
    process.exitCode = 0;
    lines = [];
    consoleLog = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
  });

  afterEach(async () => {
    console.log = consoleLog;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await disposeTestApps();
  });

  after(() => {
    process.exitCode = originalExitCode;
  });

  async function run(values: Values, env: string | undefined, register?: (child: IContainer) => void): Promise<{ lines: string[]; exitCode: typeof process.exitCode }> {
    // configurationOf always sets an env.
    class WithoutEnv extends (configurationOf(values) as Constructor<FrameworkConfiguration>) {
      constructor() {
        super();
        this.Env = undefined;
      }
    }
    const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, ...(env === undefined ? { configuration: WithoutEnv } : { config: values, env }) });
    const strategy = FakeStrategy.password({ identities: new FakeIdentityStore(), passwords: new MemoryPasswordCredentialStore() });
    child.register({ CheckConfigKitPassword: () => strategy }.CheckConfigKitPassword).as(AuthenticationStrategy);
    register?.(child);
    const command = await child.resolve(InProcessCheckConfig);
    await command.execute();
    const exitCode = process.exitCode;
    process.exitCode = 0;
    return { lines: [...lines], exitCode };
  }

  const noSecretIn = (out: string[]) => {
    const text = out.join('\n');
    expect(text).to.not.contain(STRONG);
    expect(text).to.not.contain(PUBLIC_SECRET);
  };

  it('prints a short "no findings" line and exits 0 for a sound production config', async () => {
    const r = await run(sound(), 'production');
    expect(r.lines).to.deep.eq(['authn:check-config: no findings']);
    expect(r.exitCode).to.eq(0);
  });

  it('builds the session store with the options the boot gives it', async () => {
    const values = sound();
    (values.authn as Values).session = { service: OptionsStore.name };
    const r = await run(values, 'production', (child) => child.register(OptionsStore).as(SessionProvider));
    expect(r.lines).to.deep.eq(['authn:check-config: no findings']);
    expect(r.exitCode).to.eq(0);
  });

  it('a public cookie secret without an app env: an error line per finding, exit code 1, no secret value', async () => {
    delete process.env.APP_ENV;
    delete process.env.NODE_ENV;
    const r = await run(sound({ http: { cookie: { secret: PUBLIC_SECRET } } }), undefined);
    expect(r.lines.some((l) => l.startsWith('warning env: '))).to.eq(true);
    expect(r.lines.some((l) => l.startsWith('error secrets: http.cookie.secret is the public default'))).to.eq(true);
    for (const l of r.lines) expect(l).to.match(/^(error|warning) (strategies|secrets|proxy|cors|env|mfa): \S/);
    expect(r.exitCode).to.eq(1);
    noSecretIn(r.lines);
  });

  it('an empty http.cors.origins is a warning line and exits 0', async () => {
    const r = await run(sound({ http: { cors: { origins: [] } } }), 'production');
    expect(r.lines).to.have.length(1);
    expect(r.lines[0]).to.match(/^warning cors: http\.cors\.origins is empty/);
    expect(r.exitCode).to.eq(0);
    noSecretIn(r.lines);
  });

  it('never prints a configured secret, whatever the findings', async () => {
    const values = sound({ http: { cookie: { secret: PUBLIC_SECRET }, trustProxy: null, cors: { origins: [] } } });
    (values.authn as Values).local = { pepper: { secret: STRONG, version: 2, previous: [{ secret: STRONG, version: 1 }] } };
    const r = await run(values, 'production');
    expect(r.lines.length).to.be.greaterThan(2);
    expect(r.exitCode).to.eq(1);
    noSecretIn(r.lines);
  });
});

/** A process like `spinajs authn:check-config`: the configuration, the files of the scanned cli dirs, the command. No package root. */
const cliScript = (values: Values, confirmedStep = '') => `
  const { DI } = await import('@spinajs/di');
  const { Configuration } = await import('@spinajs/configuration');
  const { configurationOf } = await import('@spinajs/testing');
  const { readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  await import('@spinajs/orm-sqlite');
  const CONFIRMED_STEP = ${JSON.stringify(confirmedStep)};
  DI.register(configurationOf(${JSON.stringify(values)}, 'production')).as(Configuration);
  await DI.resolve(Configuration);
  if (CONFIRMED_STEP) {
    const { DbMfaStore } = await import('@spinajs/authn-orm');
    const { migrateTestDatabase } = await import('@spinajs/orm/testing');
    await migrateTestDatabase();
    const store = await DI.resolve(DbMfaStore);
    const carol = { type: 'user', id: 'carol' };
    await store.putPending(carol, CONFIRMED_STEP, 'v1.AAAA.BBBB.CCCC', 'kid-cli');
    await store.confirm(carol, CONFIRMED_STEP);
  }
  const dirs = [join(process.cwd(), 'lib', 'cli'), join(process.cwd(), '..', '..', 'node_modules', '@spinajs', 'authn-local', 'lib', 'cli')];
  for (const dir of dirs) for (const f of readdirSync(dir).filter((f) => f.endsWith('.js'))) await import(pathToFileURL(join(dir, f)).href);
  const { AuthnCheckConfig } = await import(pathToFileURL(join(dirs[0], 'AuthnCheckConfig.js')).href);
  await (await DI.resolve(AuthnCheckConfig)).execute();
  console.log(JSON.stringify({ exitCode: process.exitCode ?? 0 }));
  process.exit(0);
`;

async function cliProcess(strategies: unknown, authnExtra: Values = {}, confirmedStep?: string): Promise<{ findings: string[]; exitCode: number; output: string }> {
  // The CLI loads authn-orm, so DbAuthnThrottle is the throttle and needs its hash key in production, and
  // DbMfaEnrolments asks the app's database for enrolled steps.
  const db = { DefaultConnection: 'cli', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'cli', Migration: { Table: 'orm_migrations' } }] };
  const values = { ...sound(), db, authn: { strategies, session: SHARED_STORE, mfa: { steps: [], encryptionKey: { secret: STRONG } }, audit: { hashKey: { secret: STRONG } }, ...authnExtra } };
  const { result, output } = await runNode<{ exitCode: number }>(['--input-type=module', '-e', cliScript(values, confirmedStep)]);
  const findings = output.split(/\r?\n/).filter((l) => /^(error|warning) [a-z]+: /.test(l) || l === 'authn:check-config: no findings');
  return { findings, output, exitCode: result.exitCode };
}

describe('authn:check-config in a process that loads only what the CLI loads', function () {
  this.timeout(120000);

  it('finds the strategy of an installed authn package: LocalPasswordStrategy gives no strategies error', async () => {
    const r = await cliProcess([{ name: 'local', service: 'LocalPasswordStrategy' }]);
    expect(r.findings).to.deep.eq(['authn:check-config: no findings']);
    expect(r.exitCode).to.eq(0);
  });

  it('reports a confirmed step of authn_mfa that authn.mfa.steps does not list, naming the step only', async () => {
    const r = await cliProcess([{ name: 'local', service: 'LocalPasswordStrategy' }], {}, 'totp');
    expect(r.findings).to.have.length(1);
    expect(r.findings[0]).to.match(/^error mfa: users are enrolled in 1 MFA step\(s\) authn\.mfa\.steps does not list \("totp"\)/);
    expect(r.findings[0]).to.not.contain('carol');
    expect(r.exitCode).to.eq(1);
  });

  it('finds the strategy of an installed authn-webauthn', async () => {
    const r = await cliProcess([{ name: 'passkey', service: 'PasskeyStrategy' }]);
    expect(r.findings).to.deep.eq(['authn:check-config: no findings']);
    expect(r.exitCode).to.eq(0);
  });

  it('reports the default session store, which the boot refuses in production', async () => {
    const r = await cliProcess([{ name: 'local', service: 'LocalPasswordStrategy' }], { session: {} });
    expect(r.findings).to.have.length(1);
    expect(r.findings[0]).to.match(/^error session: MemorySessionStore keeps sessions in process memory/);
    expect(r.exitCode).to.eq(1);
  });

  it('still reports a strategy no installed package provides', async () => {
    const r = await cliProcess([{ name: 'x', service: 'NoSuchStrategy' }]);
    expect(r.findings.filter((l) => l.startsWith('error strategies: '))).to.have.length(1);
    expect(r.exitCode).to.eq(1);
  });

  it('reports what the authn schema refuses although the schema was not applied at resolve time, never a secret', async () => {
    const other = 'j'.repeat(64);
    const local = { pepper: { secret: STRONG, version: 1, previous: [{ secret: other, version: 1 }] } };
    const r = await cliProcess([{ name: 'local', service: 'LocalPasswordStrategy' }], { local });
    expect(r.findings.some((l) => l.startsWith('error schema: authn.local.pepper.previous.0.version '))).to.eq(true);
    expect(r.exitCode).to.eq(1);
    expect(r.output).to.not.contain(STRONG).and.not.contain(other);
  });

  it('reports a non-array authn.strategies as a schema finding instead of crashing', async () => {
    const r = await cliProcess({ name: 'local', service: 'LocalPasswordStrategy' });
    expect(r.findings.some((l) => l.startsWith('error schema: authn.strategies '))).to.eq(true);
    expect(r.exitCode).to.eq(1);
  });
});
