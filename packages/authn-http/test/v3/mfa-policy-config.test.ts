import 'mocha';
import { expect } from 'chai';
import { InvalidOption } from '@spinajs/exceptions';
import { MfaEnrolmentMismatch, MfaStepNotListed } from '@spinajs/authn';
import { MfaPolicy, Session } from '@spinajs/authn/contracts';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { SESSION_PENDING_STEPS_KEY } from '@spinajs/authn-session';

import '../../src/api.js';
import { MfaSatisfied, PendingMfaEnrolment, mfaPolicyOf } from '../../src/policies/v3/mfa.js';
import { LoginAnswers } from '../../src/v3/login-answers.js';
import { bindContainer } from '../support/bind-container.js';
import { configurationViolations, createTestApp, disposeTestApps, fakeContainer } from '@spinajs/testing';
import { bindConfigurationContainer } from '@spinajs/configuration';
import type { IContainer } from '@spinajs/di';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA];

const policy = { required: async () => ['totp'], steps: async () => new Map() };
const named = { CustomPolicy: () => policy }.CustomPolicy;

const session = (stored?: unknown) => new Session({ handle: { id: 'x', state: 'pending' }, identity: { type: 'user', id: 'u1' }, facts: { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(0) }, data: [[SESSION_PENDING_STEPS_KEY, stored]] });

const pendingSteps = (container: IContainer, pending: Session, service: string) => bindContainer(bindConfigurationContainer(new LoginAnswers(), fakeContainer({ 'authn.mfa.policy.service': service })), container).pendingSteps(pending);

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

  it('mfaPolicyOf finds the registration by the name it is given, with no fallback of its own', async () => {
    const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
    child.register(named).as(MfaPolicy);
    expect(await mfaPolicyOf(child, 'CustomPolicy')).to.eq(policy);
    let error: unknown;
    try {
      await mfaPolicyOf(child, 'Missing');
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(InvalidOption);
    expect(String(error)).to.contain('no MfaPolicy is registered');
  });

  it('mfaPolicyOf and pendingSteps refuse a name that came past the schema unset or empty', async () => {
    const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
    child.register(named).as(MfaPolicy);
    for (const name of [undefined, '']) {
      for (const ask of [() => mfaPolicyOf(child, name as unknown as string), () => pendingSteps(child, session(undefined), name as unknown as string)]) {
        let error: unknown;
        try {
          await ask();
        } catch (e) {
          error = e;
        }
        expect(error, String(name)).to.be.instanceOf(InvalidOption);
      }
    }
  });

  it('pendingSteps asks the named policy unless the session stored its steps', async () => {
    const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
    child.register(named).as(MfaPolicy);
    expect(await pendingSteps(child, session(undefined), 'CustomPolicy')).to.deep.eq(['totp']);
    expect(await pendingSteps(child, session(['recovery']), 'CustomPolicy')).to.deep.eq(['recovery']);
  });

  it('pendingSteps answers no step when the policy refuses the identity over its stored enrolments; another error still throws', async () => {
    const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
    let failure: Error = new MfaStepNotListed(['totp']);
    const refusing = { required: async () => Promise.reject(failure), steps: async () => new Map() };
    child.register({ RefusingPolicy: () => refusing }.RefusingPolicy).as(MfaPolicy);
    expect(await pendingSteps(child, session(undefined), 'RefusingPolicy')).to.deep.eq([]);
    failure = new MfaEnrolmentMismatch(['totp']);
    expect(await pendingSteps(child, session([]), 'RefusingPolicy')).to.deep.eq([]);
    failure = new RangeError('mfa store down');
    let error: unknown;
    try {
      await pendingSteps(child, session(undefined), 'RefusingPolicy');
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(RangeError);
  });
});
