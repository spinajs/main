import assert from 'node:assert/strict';
import 'mocha';
import type { IContainer } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

import { COMPANY_MODE_UNKNOWN, ExternalSubjectAdmission, IdentityStore, DefaultExternalSubjectAdmission, ProvisionRefused, externalName, registrationOf, statusRefusal } from '../../src/index.js';
import type { AdmissionVerdict, AuthnContext, ExternalSubject, IdentityRef, IdentityStatus } from '../../src/index.js';
import { TestLog } from '../audit/test-log.js';
import { buildCore, configuredChild, useHarnessLog, violationPaths } from '../behaviour/harness.js';
import type { CoreParts } from '../behaviour/harness.js';

const ctx = (): AuthnContext => ({ now: new Date(), ip: '192.0.2.10', purpose: 'login' });
const subject = (over: Partial<ExternalSubject> = {}): ExternalSubject => ({ provider: 'oidc:corp', subject: 'kc-1', email: 'n@example.test', emailVerified: true, ...over });

class KnownCompany extends DefaultExternalSubjectAdmission {
  protected readonly knowsCompanies = true;
  protected company(external: ExternalSubject): Promise<AdmissionVerdict | null> {
    return Promise.resolve(external.subject === 'acme-1' ? { allow: true, provision: true, hints: { via: 'company', landing: 'none' } } : null);
  }
}

class OneStatus extends IdentityStore {
  constructor(public st: IdentityStatus) {
    super();
  }
  findByLogin(): Promise<IdentityRef | null> {
    return Promise.resolve(null);
  }
  status(): Promise<IdentityStatus> {
    return Promise.resolve(this.st);
  }
  display(): Promise<{ email?: string; name?: string }> {
    return Promise.resolve({});
  }
}

describe('authn: registration modes and the default admission (K5)', function () {
  this.timeout(30000);
  useHarnessLog();

  let parts: CoreParts | undefined;
  afterEach(async () => {
    await parts?.dispose();
    parts = undefined;
  });

  async function admissionOf(authn: Record<string, unknown>, register?: (child: IContainer) => void): Promise<ExternalSubjectAdmission> {
    parts = await buildCore({}, { raw: { authn }, ...(register ? { register } : {}) });
    return parts.child.resolve(ExternalSubjectAdmission);
  }

  describe('registrationOf', () => {
    it('reads no mode as closed, or as open when the deprecated authn.linking.jit is on', () => {
      assert.deepEqual([...registrationOf({}, { jit: false }).modes], []);
      const legacy = registrationOf(undefined, { jit: true });
      assert.deepEqual([...legacy.modes], ['open']);
      assert.equal(legacy.fromLinkingJit, true);
    });

    it('lets a set mode decide and flags a jit switch it ignores', () => {
      const closed = registrationOf({ mode: 'closed' }, { jit: true });
      assert.deepEqual([...closed.modes], []);
      assert.equal(closed.linkingJitIgnored, true);
      assert.deepEqual([...registrationOf({ mode: ['company', 'open'] }, {}).modes], ['company', 'open']);
    });

    it('counts only known names and true, as a value set at runtime never met the schema', () => {
      assert.deepEqual([...registrationOf({ mode: 'yes' }, { jit: 'true' }).modes], []);
      assert.equal(registrationOf({ landing: 'personal-tenant' }, {}).landing, 'personal-tenant');
      assert.equal(registrationOf({ landing: 'other' }, {}).landing, 'none');
    });
  });

  describe('DefaultExternalSubjectAdmission', () => {
    it('closed: allows an email link, creates nothing', async () => {
      assert.deepEqual(await (await admissionOf({ registration: { mode: 'closed' } })).admit(subject(), ctx()), { allow: true, provision: false });
    });

    it('open: provisions with via open', async () => {
      assert.deepEqual(await (await admissionOf({ registration: { mode: 'open' } })).admit(subject(), ctx()), { allow: true, provision: true, hints: { via: 'open' } });
    });

    it('company without a directory behaves as closed', async () => {
      assert.deepEqual(await (await admissionOf({ registration: { mode: 'company' } })).admit(subject(), ctx()), { allow: true, provision: false });
    });

    it('company and open: a known directory wins, anyone else signs up openly', async () => {
      const a = await admissionOf({ registration: { mode: ['company', 'open'] } }, (child) => child.register(KnownCompany).as(ExternalSubjectAdmission));
      assert.deepEqual(await a.admit(subject({ subject: 'acme-1' }), ctx()), { allow: true, provision: true, hints: { via: 'company', landing: 'none' } });
      assert.deepEqual(await a.admit(subject({ subject: 'stranger' }), ctx()), { allow: true, provision: true, hints: { via: 'open' } });
    });

    describe('checkConfiguration', () => {
      const companyWarnings = (): number => TestLog.of('authn-boot').filter((e) => e.level === 'warn' && e.message === COMPANY_MODE_UNKNOWN).length;

      async function checkTwice(authn: Record<string, unknown>, register?: (child: IContainer) => void): Promise<void> {
        const a = await admissionOf(authn, register);
        const configuration = parts?.configuration;
        assert.ok(configuration);
        await a.checkConfiguration?.(configuration);
        await a.checkConfiguration?.(configuration);
      }

      it('warns once that company admits no sign-up when no subclass knows a directory', async () => {
        await checkTwice({ registration: { mode: 'company' } });
        assert.equal(companyWarnings(), 1);
      });

      it('stays silent for a subclass that knows companies, and for open and closed', async () => {
        await checkTwice({ registration: { mode: ['company', 'open'] } }, (child) => child.register(KnownCompany).as(ExternalSubjectAdmission));
        await parts?.dispose();
        await checkTwice({ registration: { mode: 'open' } });
        await parts?.dispose();
        await checkTwice({ registration: { mode: 'closed' } });
        assert.equal(companyWarnings(), 0);
      });
    });
  });

  describe('ProvisionRefused', () => {
    it('is an InvalidOperation that carries its reason', () => {
      const e = new ProvisionRefused('email_taken');
      assert.ok(e instanceof ProvisionRefused);
      assert.ok(e instanceof InvalidOperation);
      assert.equal(e.reason, 'email_taken');
      assert.match(e.message, /email_taken/);
    });
  });

  describe('configuration', () => {
    it('refuses an unknown mode and closed inside a list', async () => {
      assert.ok((await violationPaths(configuredChild({ authn: { registration: { mode: 'sometimes' } } }))).some((p) => p.includes('registration')));
      assert.ok((await violationPaths(configuredChild({ authn: { registration: { mode: ['closed', 'open'] } } }))).some((p) => p.includes('registration')));
    });
  });

  describe('root exports', () => {
    it('statusRefusal and its options come from the package root (plan 3 imports them)', async () => {
      const store = new OneStatus({ exists: true, active: true, banned: false, deleted: false, addressVerified: false });
      const id: IdentityRef = { type: 'user', id: 'n' };
      assert.equal(await statusRefusal(store, id), null);
      assert.equal(await statusRefusal(store, id, { requireVerifiedAddress: true }), 'unverified_address');
    });

    it('externalName reads a non-empty string claims.name and nothing else', () => {
      assert.equal(externalName(subject({ claims: { name: 'New' } })), 'New');
      assert.equal(externalName(subject({ claims: { name: '  ' } })), undefined);
      assert.equal(externalName(subject({ claims: { name: 7 } })), undefined);
      assert.equal(externalName(subject()), undefined);
    });
  });
});
