import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { checkOptions, ConfigVar, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { Injectable, NewInstance } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { BotCheckService, BotVerifier, BotVerifierRegistry } from '@spinajs/http';
import type { BotCheckInput, BotVerdict } from '@spinajs/http';
import { InternalLogger } from '@spinajs/internal-logger';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

import { RECAPTCHA_SITEVERIFY_URL, RecaptchaV2Verifier, RecaptchaV3Verifier } from '../src/index.js';
import type { IRecaptchaV3Options } from '../src/index.js';

const SECRET = 'Zq7secretXk2Lm9Pw';
const INPUT: BotCheckInput = { token: 'tok-abc', action: 'login' };

// As in the recipe docs/http-bot/recipes/01-protect-a-form-with-recaptcha-v3.md: no schema of its own.
@Injectable(BotVerifier)
@NewInstance()
export class ScoreLoggingRecaptchaVerifier extends RecaptchaV3Verifier {
  public async verify(input: BotCheckInput): Promise<BotVerdict> {
    const verdict = await super.verify(input);
    if (verdict.result !== 'unavailable') {
      this.Log.info({ action: input.action, result: verdict.result, score: verdict.score }, 'reCAPTCHA ${action}: ${result}, score ${score}');
    }
    return verdict;
  }
}

interface ITenantRecaptchaOptions extends IRecaptchaV3Options {
  readonly tenant: string;
}

@Injectable(BotVerifier)
@NewInstance()
@OptionsSchema({
  type: 'object',
  required: ['tenant'],
  properties: { tenant: { type: 'string', minLength: 1 }, maxAgeSeconds: { type: 'number', default: 60 } },
})
export class TenantRecaptchaVerifier extends RecaptchaV3Verifier {
  public readonly Tenant: string;

  constructor(options: Required<ITenantRecaptchaOptions>) {
    super(options);
    this.Tenant = options.tenant;
  }
}

const V2_DEFAULTS = { expectedHostnames: [], maxAgeSeconds: 120, timeoutMs: 3000, endpoint: RECAPTCHA_SITEVERIFY_URL };
const V3_DEFAULTS = { ...V2_DEFAULTS, minScore: 0.5 };

/** The bad keys of an entry of `type`, without the class prefix. */
function refusedKeys(type: Class<unknown>, options: Record<string, unknown>): string[] {
  try {
    checkOptions(type, { service: type.name, name: 'r', ...options });
  } catch (err) {
    expect(err).to.be.instanceOf(InvalidConfiguration);
    expect(String(err)).to.not.include(SECRET);
    return [...new Set((err as InvalidConfiguration).violations.map((v) => v.path.replace(`${type.name}.`, '')))];
  }
  return [];
}

/** Boots an app whose `login` check uses the first of `verifiers`; BotCheckService creates them at startup. */
async function boot(verifiers: Record<string, unknown>[], enabled = true) {
  return createTestApp({
    config: {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      http: { bot: { enabled, verifiers, checks: { login: { enabled: true, verifier: verifiers[0].name } } } },
    },
    resolve: [BotCheckService],
  });
}

async function bootedVerifiers(verifiers: Record<string, unknown>[]): Promise<Map<string, BotVerifier>> {
  const app = await boot(verifiers);
  return (await app.resolve(BotVerifierRegistry)).Verifiers;
}

async function bootRefusal(entry: Record<string, unknown>): Promise<InvalidConfiguration> {
  const err = await boot([entry]).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).to.be.instanceOf(InvalidConfiguration);
  expect(String(err)).to.not.include(SECRET);
  return err as InvalidConfiguration;
}

const pathsOf = (err: InvalidConfiguration) => err.violations.map((v) => v.path);

describe('http-bot: options schemas', function () {
  this.timeout(15000);

  let warn: sinon.SinonStub;
  const undeclared = () => warn.getCalls().filter((c) => String(c.args[1]).includes('is not declared by the options schema'));

  let answerAge = 0;

  beforeEach(() => {
    answerAge = 0;
    warn = sinon.stub(InternalLogger, 'warn');
    sinon.stub(globalThis, 'fetch').callsFake(() => {
      const body = { success: true, score: 0.9, action: 'login', challenge_ts: new Date(Date.now() - answerAge * 1000).toISOString(), hostname: 'app.example.com' };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
    });
  });

  afterEach(async () => {
    sinon.restore();
    await disposeTestApps();
  });

  for (const [type, defaults] of [
    [RecaptchaV3Verifier, V3_DEFAULTS],
    [RecaptchaV2Verifier, V2_DEFAULTS],
  ] as const) {
    describe(type.name, () => {
      it('fills the defaults', () => {
        const entry = { service: type.name, name: 'r', secret: SECRET };
        expect(checkOptions(type, entry)).to.deep.eq({ ...entry, ...defaults });
      });

      it('requires a non-empty secret', () => {
        for (const options of [{}, { secret: undefined }, { secret: '' }, { secret: null }]) {
          expect(refusedKeys(type, options), JSON.stringify(options)).to.deep.eq(['secret']);
        }
      });

      it('takes numbers given as strings by environment variables', () => {
        expect(checkOptions(type, { secret: SECRET, maxAgeSeconds: '90', timeoutMs: '2000' })).to.include({ maxAgeSeconds: 90, timeoutMs: 2000 });
      });

      const refused: [string, unknown[]][] = [
        ['maxAgeSeconds', ['', 'two minutes', null, 0, -1, 3601, 120_000, NaN, Infinity, '1e999', 'Infinity', {}, []]],
        ['timeoutMs', ['', 'soon', null, 0, -1, 1.5, 2 ** 31, NaN, Infinity]],
        ['endpoint', ['', null, 'http://www.google.com/recaptcha/api/siteverify', 'www.google.com', 'ftp://www.google.com']],
        ['expectedHostnames', ['app.example.com', null, [null], ['']]],
      ];
      for (const [key, values] of refused) {
        it(`refuses a bad ${key}`, () => {
          for (const value of values) {
            const keys = refusedKeys(type, { secret: SECRET, [key]: value });
            expect(keys, String(value)).to.have.length(1);
            expect(keys[0].split('.')[0], String(value)).to.eq(key);
          }
        });
      }
    });
  }

  it('bounds minScore to 0..1', () => {
    for (const value of ['', 'high', null, -0.1, 1.1, 50, NaN]) {
      expect(refusedKeys(RecaptchaV3Verifier, { secret: SECRET, minScore: value }), String(value)).to.deep.eq(['minScore']);
    }
    for (const value of [0, 1, '0.7']) {
      expect(refusedKeys(RecaptchaV3Verifier, { secret: SECRET, minScore: value }), String(value)).to.deep.eq([]);
    }
  });

  it('warns about minScore on a v2 entry, which has no score', () => {
    checkOptions(RecaptchaV2Verifier, { name: 'v2-score', secret: SECRET, minScore: 0.5 });
    expect(undeclared().map((c) => (c.args[0] as { path: string }).path)).to.deep.eq(['RecaptchaV2Verifier.minScore']);
  });

  it('refuses at startup an endpoint only the URL parser finds bad', async () => {
    const entry = { service: 'RecaptchaV3Verifier', name: 'r', secret: SECRET, endpoint: 'https://proxy.example:99999/siteverify' };
    const err = await boot([entry]).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).to.be.instanceOf(Error);
    expect(String(err)).to.not.include(SECRET);
  });

  it('takes every token as stale, or as low, when the options never went through the check', async () => {
    const complete: Required<IRecaptchaV3Options> = { service: 'RecaptchaV3Verifier', name: 'r', secret: SECRET, ...V3_DEFAULTS };
    const verdictWith = async (missing: Record<string, unknown>) => new RecaptchaV3Verifier({ ...complete, ...missing }).verify(INPUT);

    expect(await verdictWith({})).to.deep.eq({ result: 'passed', score: 0.9 });
    expect(await verdictWith({ maxAgeSeconds: undefined })).to.deep.eq({ result: 'failed', reason: 'stale_token' });
    expect(await verdictWith({ minScore: undefined })).to.deep.eq({ result: 'failed', reason: 'low_score', score: 0.9 });
  });

  describe('through a boot', () => {
    it('gives a subclass without a schema the defaults: a token older than two minutes is stale, and nothing warns', async () => {
      const verifiers = await bootedVerifiers([{ service: 'ScoreLoggingRecaptchaVerifier', name: 'recaptcha-v3', secret: SECRET, minScore: 0.1 }]);
      const verifier = verifiers.get('recaptcha-v3')!;
      expect(verifier).to.be.instanceOf(ScoreLoggingRecaptchaVerifier);
      expect(verifier).to.include({ MaxAgeSeconds: 120, TimeoutMs: 3000, Endpoint: RECAPTCHA_SITEVERIFY_URL, MinScore: 0.1 });

      answerAge = 121;
      expect(await verifier.verify(INPUT)).to.deep.eq({ result: 'failed', reason: 'stale_token' });
      answerAge = 60;
      expect(await verifier.verify(INPUT)).to.deep.eq({ result: 'passed', score: 0.9 });
      expect(undeclared()).to.deep.eq([]);
    });

    it('refuses the bad entries of that subclass, naming the path, the entry and the class', async () => {
      const entry = { service: 'ScoreLoggingRecaptchaVerifier', name: 'recaptcha-v3', secret: SECRET };
      for (const maxAgeSeconds of ['two minutes', null, 0, 120_000]) {
        const err = await bootRefusal({ ...entry, maxAgeSeconds });
        expect(pathsOf(err), String(maxAgeSeconds)).to.deep.eq(['http.bot.verifiers.0.maxAgeSeconds']);
        expect(err.message).to.include('entry recaptcha-v3').and.to.include('class ScoreLoggingRecaptchaVerifier');
      }
      expect(pathsOf(await bootRefusal({ service: entry.service, name: entry.name }))).to.deep.eq(['http.bot.verifiers.0.secret']);
      expect(pathsOf(await bootRefusal({ ...entry, endpoint: 'http://proxy.example/siteverify' }))).to.deep.eq(['http.bot.verifiers.0.endpoint']);
    });

    it('checks what a lazy value reads', () => {
      const entry = { secret: SECRET, maxAgeSeconds: new ConfigVar(() => '90') };
      expect(checkOptions(ScoreLoggingRecaptchaVerifier, entry)).to.include({ maxAgeSeconds: 90 });
      expect(refusedKeys(ScoreLoggingRecaptchaVerifier, { ...entry, maxAgeSeconds: new ConfigVar(() => 'soon') })).to.deep.eq(['maxAgeSeconds']);
    });

    it('lets a subclass add an option and a default, and keeps the bounds of its base', async () => {
      const entry = { service: 'TenantRecaptchaVerifier', name: 'acme', secret: SECRET };
      const verifiers = await bootedVerifiers([{ ...entry, tenant: 'acme' }]);
      expect(verifiers.get('acme')).to.include({ Tenant: 'acme', MaxAgeSeconds: 60, MinScore: 0.5 });
      expect(undeclared()).to.deep.eq([]);
      await disposeTestApps();

      expect(pathsOf(await bootRefusal({ ...entry, maxAgeSeconds: 0 }))).to.have.members(['http.bot.verifiers.0.tenant', 'http.bot.verifiers.0.maxAgeSeconds']);
    });

    it('takes every option the docs name without a warning', async () => {
      const common = { secret: SECRET, expectedHostnames: ['app.example.com'], maxAgeSeconds: 120, timeoutMs: 2000, endpoint: 'https://www.recaptcha.net/recaptcha/api/siteverify' };
      const verifiers = await bootedVerifiers([
        { service: 'RecaptchaV3Verifier', name: 'recaptcha-v3', minScore: 0.5, ...common },
        { service: 'RecaptchaV2Verifier', name: 'recaptcha-v2', ...common },
      ]);
      expect([...verifiers.keys()]).to.deep.eq(['recaptcha-v3', 'recaptcha-v2']);
      expect(undeclared()).to.deep.eq([]);
    });

    it('does not look at the entries while the checks are off', async () => {
      await boot([{ service: 'RecaptchaV3Verifier', name: 'recaptcha-v3', maxAgeSeconds: 'two minutes' }], false);
    });
  });
});
