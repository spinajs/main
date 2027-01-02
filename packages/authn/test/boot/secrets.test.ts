import * as chai from 'chai';
import 'mocha';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { AppEnv } from '@spinajs/authn-testing';
import { InvalidOption } from '@spinajs/exceptions';

import { MfaPolicy } from '../../src/index.js';
import type { MfaStep } from '../../src/index.js';
import { AUTHN_ENV_FALLBACK_WARNING, AUTHN_PUBLIC_COOKIE_SECRET, AuthnBootCheck } from '../../src/service/boot/index.js';
import { bind, buildCore, configurationOf } from '../behaviour/harness.js';
import { TestLog, useTestLog } from '../audit/test-log.js';

const expect = chai.expect;
const PACKAGES = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

type Values = Record<string, unknown>;

const STRONG = 'a'.repeat(64);
const COOKIE_MISSING = 'http.cookie.secret is not set: signed cookies and sessions cannot be trusted';

/** Runs each case of the enclosing suite with no APP_ENV and no NODE_ENV in the process. */
function withoutProcessEnv(): void {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ['APP_ENV', 'NODE_ENV']) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

interface EnvSources {
  readonly argv?: string;
  readonly APP_ENV?: string;
  /** The APP_ENV of a `process.env` registered in DI. */
  readonly registered?: string;
  readonly NODE_ENV?: string;
}

/** The findings of a real configuration whose env is named by these sources only; `after` runs once it is loaded. */
async function findingsWith({ argv, registered, ...env }: EnvSources, after: () => void = () => undefined): Promise<{ readonly fellBack: boolean; readonly secrets: string }> {
  const args = process.argv;
  const own = DI.get<Values>('process.env');
  if (argv !== undefined) process.argv = [...args, `--env=${argv}`];
  if (registered !== undefined) DI.register({ APP_ENV: registered }).asValue('process.env', true);
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  const child = DI.RootContainer.child();
  try {
    child.register(configurationOf({ http: { cookie: { secret: null } } }, undefined, true)).as(Configuration);
    await child.resolve(Configuration);
    after();
    const findings = await (await child.resolve(AuthnBootCheck)).findings();
    const secrets = findings.find((f) => f.topic === 'secrets');
    return { fellBack: findings.some((f) => f.message === AUTHN_ENV_FALLBACK_WARNING), secrets: `${secrets?.level}: ${secrets?.message}` };
  } finally {
    await child.dispose();
    process.argv = args;
    for (const k of Object.keys(env)) delete process.env[k];
    if (registered !== undefined) {
      DI.uncache('process.env');
      if (own) DI.register(own).asValue('process.env');
    }
  }
}

describe('authn boot: app env', () => {
  useTestLog();
  withoutProcessEnv();

  const STRICT = (env: string) => ({ fellBack: false, secrets: `error: ${COOKIE_MISSING} (env ${JSON.stringify(env)})` });
  const LENIENT = { fellBack: false, secrets: `warning: ${COOKIE_MISSING}` };
  const UNNAMED = { fellBack: true, secrets: `error: ${COOKIE_MISSING} (env "unset")` };

  for (const source of ['argv', 'APP_ENV', 'registered', 'NODE_ENV'] as const) {
    it(`takes the env that ${source} names`, async () => {
      for (const env of ['development', 'dev', 'test']) expect(await findingsWith({ [source]: env }), env).to.deep.eq(LENIENT);
      for (const env of ['production', 'prod', 'staging', 'Development']) expect(await findingsWith({ [source]: env }), env).to.deep.eq(STRICT(env));
    });
  }

  it('takes the first of --env, APP_ENV, the registered APP_ENV and NODE_ENV', async () => {
    const order = ['argv', 'APP_ENV', 'registered', 'NODE_ENV'] as const;
    for (const [i, first] of order.entries()) {
      for (const second of order.slice(i + 1)) {
        expect(await findingsWith({ [first]: 'production', [second]: 'development' }), `${first} over ${second}`).to.deep.eq(STRICT('production'));
        expect(await findingsWith({ [first]: 'development', [second]: 'production' }), `${first} over ${second}`).to.deep.eq(LENIENT);
      }
    }
  });

  it('counts an empty APP_ENV as no development', async () => {
    expect(await findingsWith({ APP_ENV: '' })).to.deep.eq(STRICT(''));
    expect(await findingsWith({ APP_ENV: '', NODE_ENV: 'development' })).to.deep.eq(STRICT(''));
  });

  it('treats a deployment that names no env as production, also when an env is set after the configuration loaded', async () => {
    expect(await findingsWith({})).to.deep.eq(UNNAMED);
    for (const k of ['NODE_ENV', 'APP_ENV']) {
      expect(await findingsWith({}, () => (process.env[k] = 'production')), k).to.deep.eq(UNNAMED);
      delete process.env[k];
    }
  });

  it('mirrors the public cookie secret of @spinajs/http', () => {
    const cookie = readFileSync(join(PACKAGES, 'http', 'src', 'cookie.ts'), 'utf8');
    expect(cookie).to.match(/HTTP_PUBLIC_COOKIE_SECRET = '([^']+)'/);
    expect(cookie.match(/HTTP_PUBLIC_COOKIE_SECRET = '([^']+)'/)![1]).to.eq(AUTHN_PUBLIC_COOKIE_SECRET);
  });
});

const COOKIE_PUBLIC = 'http.cookie.secret is the public default @spinajs/http ships; set your own';
const MFA_KEY_MISSING = 'authn.mfa.encryptionKey.secret is not set, but the MFA step(s) "fake" store secrets';
const MFA_STEPS_FAIL = 'authn.mfa.encryptionKey.secret is not set and the MFA steps cannot be resolved to tell whether they store secrets: Error while resolving the MFA steps';

interface Secrets {
  readonly cookie?: string | null;
  readonly mfaKey?: string | null;
  /** The MFA steps: one that stores secrets, one that stores none, or a policy that cannot give them. */
  readonly steps?: 'secret-storing' | 'plain' | 'broken';
}

class CountingPolicy extends MfaPolicy {
  public asked = 0;

  constructor(private readonly broken = false) {
    super();
  }

  async required(): Promise<readonly string[]> {
    return [];
  }

  async steps(): Promise<ReadonlyMap<string, MfaStep>> {
    this.asked++;
    if (this.broken) throw new Error('step failed: hunter2');
    return new Map();
  }
}

/** What a boot with these secrets does: the message it refuses with, or the secret warnings it logs. */
async function bootWith(env: string | undefined, { cookie = STRONG, mfaKey = STRONG, steps = 'secret-storing' }: Secrets, policy = steps === 'broken' ? new CountingPolicy(true) : undefined): Promise<{ refused?: string; warned: string[] }> {
  TestLog.clear();
  const mfa = { encryptionKey: { secret: mfaKey }, ...(policy ? { policy: { service: 'KitPolicy' } } : {}) };
  let refused: string | undefined;
  try {
    const p = await buildCore(env === undefined ? {} : { env: env as AppEnv }, {
      strategies: [],
      unsetEnv: env === undefined,
      secretStoringStep: steps === 'secret-storing',
      raw: { http: { cookie: { secret: cookie } }, authn: { mfa } },
      register: (child) => policy && bind(child, MfaPolicy, 'KitPolicy', policy),
    });
    await p.dispose();
  } catch (e) {
    expect(e).to.be.instanceOf(InvalidOption);
    refused = (e as Error).message;
  }
  const warned = TestLog.of('authn-boot').filter((e) => e.level === 'warn' && e.message.includes('.secret ')).map((e) => e.message);
  return { refused, warned };
}

describe('authn boot: secrets (A24, SR-16)', function () {
  // Each case boots several containers.
  this.timeout(30000);
  useTestLog();
  withoutProcessEnv();

  const WEAK: readonly { readonly title: string; readonly secrets: Secrets; readonly messages: readonly string[] }[] = [
    { title: 'a missing cookie secret', secrets: { cookie: null }, messages: [COOKIE_MISSING] },
    { title: 'an empty cookie secret', secrets: { cookie: '' }, messages: [COOKIE_MISSING] },
    { title: 'the public cookie secret', secrets: { cookie: AUTHN_PUBLIC_COOKIE_SECRET }, messages: [COOKIE_PUBLIC] },
    { title: 'a missing MFA key with a step that stores secrets', secrets: { mfaKey: null }, messages: [MFA_KEY_MISSING] },
    // Fails closed: a step that cannot be resolved may be one that stores secrets.
    { title: 'a missing MFA key with steps that cannot be resolved', secrets: { mfaKey: null, steps: 'broken' }, messages: [MFA_STEPS_FAIL] },
    { title: 'two weak secrets', secrets: { cookie: null, mfaKey: null }, messages: [COOKIE_MISSING, MFA_KEY_MISSING] },
  ];

  for (const { title, secrets, messages } of WEAK) {
    it(`refuses ${title} in every env but development and test, and says which env it took`, async () => {
      for (const env of ['production', 'prod', 'staging', 'Development', undefined]) {
        const { refused, warned } = await bootWith(env, secrets);
        expect(refused, env).to.eq(`authn boot refused: ${messages.map((m) => `${m} (env "${env ?? 'unset'}")`).join('; ')}`);
        expect(warned, env).to.deep.eq([]);
      }
    });

    it(`only warns about ${title} in development and test`, async () => {
      for (const env of ['development', 'dev', 'test']) {
        expect(await bootWith(env, secrets), env).to.deep.eq({ refused: undefined, warned: messages });
      }
    });
  }

  it('boots without a word when the secrets are strong, or no step stores secrets', async () => {
    for (const secrets of [{}, { mfaKey: null, steps: 'plain' }] as const) {
      expect(await bootWith('production', secrets)).to.deep.eq({ refused: undefined, warned: [] });
    }
  });

  it('asks for the steps only when the MFA key is missing', async () => {
    const policy = new CountingPolicy();
    await bootWith('production', {}, policy);
    expect(policy.asked).to.eq(0);
    await bootWith('production', { mfaKey: null }, policy);
    expect(policy.asked).to.eq(1);
  });

  it('takes NODE_ENV as the named env', async () => {
    for (const [env, refused] of [['development', false], ['test', false], ['production', true]] as const) {
      process.env.NODE_ENV = env;
      expect((await bootWith(undefined, { cookie: null })).refused !== undefined, env).to.eq(refused);
    }
  });
});

describe('DefaultAuthnService boot: secrets', function () {
  // Each case boots one or two containers.
  this.timeout(20000);
  useTestLog();

  const unresolvableStep = { http: { cookie: { secret: STRONG } }, authn: { mfa: { steps: [{ name: 'totp', service: 'NotRegistered' }], encryptionKey: { secret: null } } } };

  it('fails boot with the policy own message when an interactive strategy lists steps that cannot be resolved', async () => {
    let error: unknown;
    try {
      const p = await buildCore({ env: 'production' }, { raw: unresolvableStep });
      await p.dispose();
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(Error);
    expect((error as Error).message).to.contain('authn.mfa.steps').and.contain('NotRegistered').and.not.contain('encryptionKey');
  });

  for (const env of ['production', 'development'] as const) {
    it(`fails boot in ${env} with the steps error, before the secrets check, when no strategy is listed and the steps cannot be resolved`, async () => {
      let error: unknown;
      try {
        const p = await buildCore({ env }, { strategies: [], raw: unresolvableStep });
        await p.dispose();
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(Error);
      expect((error as Error).message).to.contain('authn.mfa.steps').and.contain('NotRegistered').and.not.contain('encryptionKey');
    });
  }

  describe('with no env set (SR-16)', () => {
    withoutProcessEnv();

    const cookie = (secret: string): Values => ({ http: { cookie: { secret } } });

    it('logs that no env is set', async () => {
      const p = await buildCore({}, { strategies: [], unsetEnv: true, raw: cookie(STRONG) });
      await p.dispose();
      expect(TestLog.of('authn-boot').filter((e) => e.level === 'warn' && e.message === AUTHN_ENV_FALLBACK_WARNING)).to.have.length(1);
    });

    it('SR-16 a deployment without any env refuses the public cookie secret', async () => {
      let error: unknown;
      try {
        const p = await buildCore({}, { strategies: [], unsetEnv: true, raw: cookie(AUTHN_PUBLIC_COOKIE_SECRET) });
        await p.dispose();
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(InvalidOption);
      expect((error as Error).message).to.contain('http.cookie.secret');
    });

    it('boots with the public cookie secret when development is named', async () => {
      const p = await buildCore({ env: 'development' }, { strategies: [], raw: cookie(AUTHN_PUBLIC_COOKIE_SECRET) });
      await p.dispose();
    });
  });
});
