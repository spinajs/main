import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { BotCheckMiddleware, BotVerifier, BotVerifierRegistry, CONTROLLED_DESCRIPTOR_SYMBOL } from '@spinajs/http';
import type { BotCheckInput, BotVerdict, IControllerDescriptor } from '@spinajs/http';
import { getOwnPath } from '@spinajs/util';

import { AuthnCodeLoginController } from '../../src/v3/controllers/AuthnCodeLoginController.js';
import { AuthnLoginController } from '../../src/v3/controllers/AuthnLoginController.js';
import { AuthnPasskeyController } from '../../src/v3/controllers/AuthnPasskeyController.js';
import { AuthnPasswordController } from '../../src/v3/controllers/AuthnPasswordController.js';
import { AuthnRegistrationController } from '../../src/v3/controllers/AuthnRegistrationController.js';
import { expectFailureBody } from './answers.js';
import { Client, bind, config, events, passwordStrategy, resetRecorders, seedUser, startApp, stopApp, throttle } from './app.js';

class RecordingBotVerifier extends BotVerifier {
  public readonly calls: BotCheckInput[] = [];
  public verdict: BotVerdict = { result: 'passed' };

  public async verify(input: BotCheckInput): Promise<BotVerdict> {
    this.calls.push(input);
    return this.verdict;
  }
}

type ControllerClass = abstract new (...args: never[]) => object;

const CHECKS: [ControllerClass, string, string][] = [
  [AuthnLoginController, 'login', 'login'],
  [AuthnRegistrationController, 'register', 'register'],
  [AuthnPasswordController, 'requestReset', 'password_reset'],
  [AuthnCodeLoginController, 'request', 'code_request'],
  [AuthnPasskeyController, 'challenge', 'passkey_challenge'],
];

function middlewaresOf(controller: ControllerClass, method: string) {
  const descriptor = Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, controller.prototype) as IControllerDescriptor;
  return descriptor.Routes.get(method)!.Middlewares;
}

describe('3.0 bot checks (HARD-BOT B2)', function () {
  this.timeout(60000);
  let verifier: RecordingBotVerifier;

  beforeEach(resetRecorders);
  afterEach(stopApp);

  describe('the shipped configuration', () => {
    beforeEach(() => startApp());

    it('marks login, register, reset request, code request and passkey challenge with their check', () => {
      for (const [controller, method, check] of CHECKS) {
        const bot = middlewaresOf(controller, method).filter((m) => m.Type === BotCheckMiddleware);
        expect(bot, `${controller.name}.${method}`).to.deep.eq([{ Type: BotCheckMiddleware, Options: [check] }]);
      }
    });

    it('ships every check off, on recaptcha-v3, refusing when the provider is down', () => {
      expect(config().get('http.bot.enabled')).to.eq(false);
      for (const [, , check] of CHECKS) {
        expect(config().get(`http.bot.checks.${check}`), check).to.deep.eq({ enabled: false, verifier: 'recaptcha-v3', action: check, onUnavailable: 'refuse' });
      }
    });

    it('logs in with no token, and never resolves a verifier', async () => {
      const u = await seedUser();
      const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(DI.get(BotVerifierRegistry), 'the verifier registry').to.not.be.ok;
    });
  });

  describe('with the login check on', () => {
    beforeEach(() => {
      verifier = new RecordingBotVerifier({ name: 'recaptcha-v3' });
      return startApp({
        config: { 'http.bot.verifiers': [{ service: 'V3AppBotVerifier', name: 'recaptcha-v3' }], 'http.bot.checks.login.enabled': true, 'http.bot.enabled': true },
        register: (c) => bind(c, BotVerifier, 'V3AppBotVerifier', () => verifier),
      });
    });

    it('refuses a login without a token: 400 bot_check_failed, no-store, no throttle attempt, no strategy, no audit', async () => {
      const u = await seedUser();
      const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
      expect(res.status, JSON.stringify(res.body)).to.eq(400);
      expect(res.body).to.deep.eq({ error: 'bot_check_failed', reason: 'missing' });
      expect(res.headers['cache-control']).to.eq('no-store');
      expect(throttle.attempts).to.have.length(0);
      expect(passwordStrategy.verifyCalls).to.have.length(0);
      expect(events.ofType('login')).to.deep.eq([]);
      expect(events.all()).to.deep.eq([]);
      expect(verifier.calls).to.be.empty;
    });

    it('refuses a token the verifier fails, with the same answer shape', async () => {
      verifier.verdict = { result: 'failed', reason: 'low_score', score: 0.1 };
      const u = await seedUser();
      const res = await new Client().post('/auth/login', { login: u.login, password: u.password }, { 'x-bot-token': 'tok' });
      expect(res.status).to.eq(400);
      expect(res.body).to.deep.eq({ error: 'bot_check_failed', reason: 'failed' });
      expect(throttle.attempts).to.have.length(0);
    });

    it('answers 503 bot_check_unavailable when the verifier is down', async () => {
      verifier.verdict = { result: 'unavailable', reason: 'timeout' };
      const u = await seedUser();
      const res = await new Client().post('/auth/login', { login: u.login, password: u.password }, { 'x-bot-token': 'tok' });
      expect(res.status).to.eq(503);
      expect(res.body).to.deep.eq({ error: 'bot_check_unavailable' });
      expect(res.headers['retry-after']).to.eq('30');
      expect(throttle.attempts).to.have.length(0);
    });

    it('logs in with a passed token; the verifier gets the token and the login action', async () => {
      const u = await seedUser();
      const c = new Client();
      const res = await c.post('/auth/login', { login: u.login, password: u.password }, { 'x-bot-token': 'tok-ok' });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(c.cookie).to.not.eq(null);
      expect(verifier.calls).to.have.length(1);
      expect(verifier.calls[0]).to.include({ token: 'tok-ok', action: 'login' });
      expect(events.ofType('login')).to.have.length(1);
    });

    it('keeps the uniform 401 for wrong credentials once the check passes (A02)', async () => {
      const u = await seedUser();
      const res = await new Client().post('/auth/login', { login: u.login, password: 'wrong-password' }, { 'x-bot-token': 'tok' });
      expectFailureBody(res);
      expect(throttle.attempts.filter((a) => a.flow === 'login')).to.have.length(1);
    });

    it('leaves the routes whose check stays off alone', async () => {
      const res = await new Client().post('/auth/password/reset-request', { login: 'nobody@example.test' });
      expect(getOwnPath(res.body, 'error')).to.not.eq('bot_check_failed');
      expect(verifier.calls).to.be.empty;
    });
  });
});
