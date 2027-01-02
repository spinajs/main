import 'mocha';
import { expect } from 'chai';
import { InvalidOption } from '@spinajs/exceptions';
import type { IController, IRoute, Request } from '@spinajs/http';
import { MfaEnrolmentMismatch, MfaStepNotListed } from '@spinajs/authn';
import { MfaPolicy, MfaStep, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnFacts, IdentityRef } from '@spinajs/authn/contracts';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { EnrolledMfaPolicy, FakeMfaStep } from '@spinajs/authn-testing';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

import { MfaSatisfied, PendingMfaEnrolment } from '../../src/policies/v3/mfa.js';
import { AuthnLoginController } from '../../src/v3/controllers/AuthnLoginController.js';
import { bind, startHttpApp } from './app.js';
import type { HttpApp } from './app.js';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA];
const ALICE: IdentityRef = { type: 'user', id: 'alice' };
const FACTS: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() };

describe('the MfaPolicy authn.mfa.policy.service names', function () {
  this.timeout(20000);
  afterEach(disposeTestApps);

  const childApp = (mfa: Record<string, unknown>) => createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { mfa } } });

  it('defaults to DefaultMfaPolicy and names an empty service', async () => {
    expect((await childApp({})).config.get('authn.mfa.policy.service')).to.eq('DefaultMfaPolicy');
    expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: { mfa: { policy: { service: '' } } } } })).to.include('authn.mfa.policy.service');
  });

  for (const type of [MfaSatisfied, PendingMfaEnrolment]) {
    it(`${type.name} is built with it, and is not built for an unknown name or a service that is no MfaPolicy`, async () => {
      const policy = new EnrolledMfaPolicy([]);
      const build = async (service: string) => {
        const { container } = await childApp({ policy: { service } });
        bind(container, MfaPolicy, 'CustomPolicy', policy);
        bind(container, MfaPolicy, 'NoPolicy', {});
        container.register<unknown>(type).asSelf();
        return container.resolve(type);
      };
      expect(await build('CustomPolicy')).to.have.property('Policy', policy);
      for (const service of ['Missing', 'NoPolicy']) {
        const error = await build(service).catch((e: unknown) => e);
        expect(error, service).to.be.instanceOf(InvalidOption);
        expect(String(error), service).to.contain('authn.mfa.policy.service');
      }
    });
  }

  it('DefaultMfaPolicy lets an OIDC login of an enrolled identity pass MfaSatisfied until authn.mfa.policy.methods lists oidc', async () => {
    const principal = { ...ALICE, authenticated: true, source: 'session', attributes: {}, authn: { ...FACTS, method: 'oidc', strategy: 'oidc:kit' } };
    const ask = async (policy: Record<string, unknown>): Promise<unknown> => {
      const { container } = await childApp({ policy, steps: [{ name: 'totp', service: 'SuiteStep' }] });
      const step = new FakeMfaStep({ name: 'totp' });
      step.enrol(ALICE);
      bind(container, MfaStep, 'SuiteStep', step);
      container.register(MfaSatisfied).asSelf();
      const satisfied = await container.resolve(MfaSatisfied);
      return satisfied.execute({ storage: { AuthnPrincipal: principal } } as unknown as Request, {} as IRoute, {} as IController).catch((e: unknown) => e);
    };
    expect(await ask({})).to.eq(undefined);
    expect(await ask({ methods: ['password', 'oidc'] })).to.have.property('error', 'mfa_required');
  });
});

describe('GET /auth tells a pending session the steps it waits for', function () {
  this.timeout(60000);

  let app: HttpApp;
  let answer: () => Promise<readonly string[]>;

  before(async () => {
    const policy = new EnrolledMfaPolicy([new FakeMfaStep({ name: 'totp' })]);
    policy.required = () => answer();
    app = await startHttpApp({
      controllers: [AuthnLoginController],
      authn: { mfa: { policy: { service: 'SuiteMfaPolicy' } } },
      register: (c) => bind(c, MfaPolicy, 'SuiteMfaPolicy', policy),
    });
  });

  after(() => app?.dispose());

  async function whoami(steps: readonly string[]) {
    const { id } = await (await app.container.resolve(SessionIssuer)).issue(ALICE, FACTS, { pending: { steps } });
    return app.send('/auth', { headers: { cookie: app.cookie(id) } });
  }

  it('the steps the session stored, else those of the policy', async () => {
    answer = async () => ['totp'];
    expect((await whoami(['recovery'])).body).to.deep.eq({ MfaRequired: ['recovery'], MfaEnrol: [] });
    expect((await whoami([])).body).to.deep.eq({ MfaRequired: ['totp'], MfaEnrol: ['totp'] });
  });

  it('no step when the policy refuses the identity over its stored enrolments; another error fails the request', async () => {
    for (const refusal of [new MfaStepNotListed(['totp']), new MfaEnrolmentMismatch(['totp'])]) {
      answer = () => Promise.reject(refusal);
      expect((await whoami([])).body, refusal.name).to.deep.eq({ MfaRequired: [], MfaEnrol: [] });
    }
    answer = () => Promise.reject(new RangeError('mfa store down'));
    expect((await whoami([])).status).to.eq(500);
  });
});
