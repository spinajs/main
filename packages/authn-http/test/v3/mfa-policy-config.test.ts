import 'mocha';
import { expect } from 'chai';
import { InvalidOption } from '@spinajs/exceptions';
import { MfaEnrolmentMismatch, MfaStepNotListed } from '@spinajs/authn';
import { MfaPolicy, Session } from '@spinajs/authn/contracts';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { SESSION_PENDING_STEPS_KEY } from '@spinajs/authn-session';

import '../../src/api.js';
import { MfaSatisfied, PendingMfaEnrolment } from '../../src/policies/v3/mfa.js';
import { LoginAnswers } from '../../src/v3/login-answers.js';
import { bindContainer } from '../support/bind-container.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA];

const policy = { required: async () => ['totp'], steps: async () => new Map() };
const named = { CustomPolicy: () => policy }.CustomPolicy;

const session = (stored?: unknown) => new Session({ handle: { id: 'x', state: 'pending' }, identity: { type: 'user', id: 'u1' }, facts: { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(0) }, data: [[SESSION_PENDING_STEPS_KEY, stored]] });

/** LoginAnswers of a container whose configuration names `service` and where `factory` is registered as an MfaPolicy. */
const loginAnswers = async (service: string, factory: () => unknown = named) => {
  const { container } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { mfa: { policy: { service } } } } });
  container.register<unknown>(factory).as(MfaPolicy);
  return bindContainer(new LoginAnswers(), container);
};

describe('the MfaPolicy authn.mfa.policy.service names', () => {
  afterEach(disposeTestApps);

  it('defaults to DefaultMfaPolicy and names an empty service', async () => {
    const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
    expect(configuration.get('authn.mfa.policy.service')).to.eq('DefaultMfaPolicy');
    expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: { mfa: { policy: { service: '' } } } } })).to.include('authn.mfa.policy.service');
  });

  for (const type of [MfaSatisfied, PendingMfaEnrolment]) {
    it(`${type.name} is built with it, and is not built for an unknown name or a service that is no MfaPolicy`, async () => {
      const build = async (service: string) => {
        const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { mfa: { policy: { service } } } } });
        child.register(named).as(MfaPolicy);
        child.register({ NoPolicy: () => ({}) }.NoPolicy).as(MfaPolicy);
        child.register<unknown>(type).asSelf();
        return child.resolve(type);
      };
      expect(await build('CustomPolicy')).to.have.property('Policy', policy);
      for (const service of ['Missing', 'NoPolicy']) {
        const error = await build(service).catch((e: unknown) => e);
        expect(error, service).to.be.instanceOf(InvalidOption);
        expect(String(error), service).to.contain('authn.mfa.policy.service');
      }
    });
  }

  it('LoginAnswers finds the registration by the configured name, and refuses an unknown name or a service that is no MfaPolicy', async () => {
    expect(await (await loginAnswers('CustomPolicy')).mfaPolicy()).to.eq(policy);
    const unknown = await (await loginAnswers('Missing')).mfaPolicy().catch((e: unknown) => e);
    expect(unknown).to.be.instanceOf(InvalidOption);
    expect(String(unknown)).to.contain('no MfaPolicy is registered');
    const wrong = await (await loginAnswers('NoPolicy', { NoPolicy: () => ({}) }.NoPolicy)).mfaPolicy().catch((e: unknown) => e);
    expect(wrong).to.be.instanceOf(InvalidOption);
    expect(String(wrong)).to.contain('is not an MfaPolicy');
  });

  it('pendingSteps asks the named policy unless the session stored its steps', async () => {
    const answers = await loginAnswers('CustomPolicy');
    expect(await answers.pendingSteps(session(undefined))).to.deep.eq(['totp']);
    expect(await answers.pendingSteps(session(['recovery']))).to.deep.eq(['recovery']);
  });

  it('pendingSteps answers no step when the policy refuses the identity over its stored enrolments; another error still throws', async () => {
    let failure: Error = new MfaStepNotListed(['totp']);
    const refusing = { required: async () => Promise.reject(failure), steps: async () => new Map() };
    const answers = await loginAnswers('RefusingPolicy', { RefusingPolicy: () => refusing }.RefusingPolicy);
    expect(await answers.pendingSteps(session(undefined))).to.deep.eq([]);
    failure = new MfaEnrolmentMismatch(['totp']);
    expect(await answers.pendingSteps(session([]))).to.deep.eq([]);
    failure = new RangeError('mfa store down');
    expect(await answers.pendingSteps(session(undefined)).catch((e: unknown) => e)).to.be.instanceOf(RangeError);
  });
});
