import 'mocha';
import { expect } from 'chai';
import { AUTHZ_CONFIGURATION_SCHEMA, AuthzConfigError, AuthzDomains, DecisionAudit, authzStorage, subtractFieldGlobs } from '@spinajs/authz';
import type { AuthzService } from '@spinajs/authz';
import { RecordingAudit, bindConfiguration, bootConfiguration, testHost, violationPaths } from '@spinajs/authz-testing';
import type { IContainer } from '@spinajs/di';
import type { IRouteParameter } from '@spinajs/http';

import { auditUnscoped } from '../src/domains.js';
import { AuthzInputFieldFilter, PrincipalMiddleware, decisionFields } from '../src/index.js';

/** An AuthzDomains that is not the host's: it cannot tell a domain's config lineage. */
class ForeignDomains extends AuthzDomains {
  create(): IContainer {
    throw new Error('not used');
  }
  container(): IContainer {
    throw new Error('not used');
  }
  service(): Promise<AuthzService> {
    throw new Error('not used');
  }
  resolved(): undefined {
    throw new Error('not used');
  }
  names(): readonly string[] {
    return ['root'];
  }
  describe(): undefined {
    throw new Error('not used');
  }
  lineage(): readonly string[] {
    throw new Error('not used');
  }
}

describe('authz-http reads the authz section through @Config', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(authz: Record<string, unknown>): Promise<IContainer> {
    const booted = await bootConfiguration({ authz }, [AUTHZ_CONFIGURATION_SCHEMA]);
    children.push(booted.child);
    return booted.child;
  }

  const anonymousOf = (child: IContainer) => (bindConfiguration(new PrincipalMiddleware(), child) as unknown as { AnonymousEnabled: boolean }).AnonymousEnabled;

  it('PrincipalMiddleware reads authz.principals.anonymous.enabled of its container, on by default', async () => {
    expect(anonymousOf(await boot({ principals: { anonymous: { enabled: false } } }))).to.equal(false);
    expect(anonymousOf(await boot({}))).to.equal(true);
  });

  it('refuses a malformed authz.principals.anonymous.enabled at boot', async () => {
    expect(await violationPaths(boot({ principals: { anonymous: { enabled: 'yes' } } }))).to.include('authz.principals.anonymous.enabled');
  });

  describe('with the host domains', () => {
    before(async () => {
      await testHost.installHost();
      await testHost.domains();
    });

    after(() => testHost.uninstallHost());

    afterEach(() => testHost.resetHost());

    it('decisionFields applies fields.neverRead of a named domain before and after the domain has booted', async () => {
      testHost.config().set(['authz', 'fields'], { neverRead: ['Root'], write: { mode: 'reject' } });
      testHost.config().set(['authz', 'domains', 'archive'], { fields: { neverRead: ['Secret'] } });
      const domains = await testHost.domains();
      domains.create('archive');

      const before = decisionFields(domains, undefined, 'archive');
      expect(before).to.deep.equal({ read: subtractFieldGlobs(['*'], ['Secret']), write: subtractFieldGlobs(['*'], ['Secret']), writeMode: 'reject', neverRead: ['Secret'] });

      await domains.service('archive');
      testHost.config().set(['authz', 'domains', 'archive'], { fields: { neverRead: ['Late'] } });
      expect(decisionFields(domains, undefined, 'archive')).to.deep.equal(before);
    });

    it('decisionFields refuses a domain that does not exist', async () => {
      const domains = await testHost.domains();

      expect(() => decisionFields(domains, undefined, 'nope')).to.throw(AuthzConfigError, /"nope" does not exist/);
    });

    it('auditUnscoped boots the domain and records with the DecisionAudit its service picked', async () => {
      const audit = new RecordingAudit();
      testHost.registerInRoot(DecisionAudit, testHost.instance(audit));

      await auditUnscoped('root', { kind: 'unscoped', principal: { type: 'user', id: 'alice' }, reason: 'export' });

      expect((await testHost.domains()).resolved('root')).to.not.equal(undefined);
      expect(audit.of('unscoped')).to.deep.equal([{ kind: 'unscoped', principal: { type: 'user', id: 'alice' }, reason: 'export' }]);
    });

    it('auditUnscoped does not wait for the write, which may wait for a transaction around the request', async () => {
      let written = false;
      let endTransaction = (): void => undefined;
      const transaction = new Promise<void>((resolve) => (endTransaction = resolve));
      class WaitingAudit extends DecisionAudit {
        async record(): Promise<void> {
          await transaction;
          written = true;
        }
      }
      testHost.registerInRoot(DecisionAudit, testHost.instance(new WaitingAudit()));

      await auditUnscoped('root', { kind: 'unscoped', principal: { type: 'user', id: 'alice' }, reason: 'export' });

      expect(written).to.equal(false);
      endTransaction();
    }).timeout(5000);

    it('auditUnscoped records nothing when the booted domain has audit.unscoped off', async () => {
      const audit = new RecordingAudit();
      testHost.registerInRoot(DecisionAudit, testHost.instance(audit));
      testHost.config().set(['authz', 'audit', 'unscoped'], false);

      await auditUnscoped('root', { kind: 'unscoped', principal: { type: 'user', id: 'alice' }, reason: 'export' });

      expect(audit.of('unscoped')).to.deep.equal([]);
    });
  });

  describe('without the host domains', () => {
    it('decisionFields refuses instead of falling back to the default fields.neverRead', () => {
      expect(() => decisionFields(new ForeignDomains(), undefined, 'root')).to.throw(AuthzConfigError, /host AuthzDomains/);
    });

    it('the input filter refuses a body instead of letting the configured fields.neverRead through', () => {
      const filter = Object.defineProperties(new AuthzInputFieldFilter(), { Domains: { value: new ForeignDomains() } });
      const parameter = { Type: 'FromBody', Name: 'body' } as unknown as IRouteParameter;

      expect(() => authzStorage().run({ AuthzHttpRoute: { domain: 'root' } }, () => filter.filter({ name: 'n', Secret: 's' }, parameter))).to.throw(AuthzConfigError);
    });
  });
});
