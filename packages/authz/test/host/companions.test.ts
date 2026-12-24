import * as chai from 'chai';
import 'mocha';
import { StaticModel, servicePrincipal, userPrincipal, withCompanions } from '@spinajs/authz-testing';
import { TRUE, readDomainConfig } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';

import { activateInRoot, childWith, domains, installHost, resetHost, rootService, setConfig, uninstallHost, violationsOf } from './support.js';

const expect = chai.expect;

const doc1: ResourceRef = { type: 'doc', id: '1' };
const alice = userPrincipal('alice');
const bot = withCompanions(servicePrincipal('bot'), [{ type: 'user', id: 'alice' }]);

describe('authz.principals.companions', function () {
  this.timeout(10000);

  describe('config', () => {
    it('is allow by default and merges per level: a domain may refuse what its parent allows', async () => {
      const { child, configuration } = await childWith({});
      expect(readDomainConfig(configuration.get('authz'), ['root']).principals.companions).to.equal('allow');
      await child.dispose();
      const authz = { principals: { companions: 'allow' }, domains: { a: { principals: { companions: 'refuse' } }, b: { parent: 'a' } } };
      expect(readDomainConfig(authz, ['root']).principals.companions).to.equal('allow');
      expect(readDomainConfig(authz, ['root', 'a']).principals.companions).to.equal('refuse');
      expect(readDomainConfig(authz, ['root', 'a', 'b']).principals.companions).to.equal('refuse');
      expect(readDomainConfig({ principals: { companions: 'refuse' } }, ['root', 'c']).principals.companions).to.equal('refuse');
    });
  });

  describe('in the host', () => {
    before(async () => {
      await installHost();
    });

    after(async () => {
      await uninstallHost();
    });

    beforeEach(async () => {
      await resetHost();
      setConfig('authz.permissions', { 'doc:read': {} });
      activateInRoot(new StaticModel({ name: 'm', votes: { '*': { permitWhen: TRUE } } }));
    });

    it('the schema takes allow or refuse at the root and in a domain, and nothing else', async () => {
      const { child, configuration } = await childWith({ authz: { principals: { companions: 'refuse' }, domains: { a: { principals: { companions: 'allow' } } } } });
      try {
        expect(configuration.get(['authz', 'principals', 'companions'])).to.equal('refuse');
      } finally {
        await child.dispose();
      }
      expect(await violationsOf({ authz: { principals: { companions: 'maybe' } } })).to.include('authz.principals.companions');
      expect(await violationsOf({ authz: { domains: { a: { principals: { companions: 'never' } } } } })).to.include('authz.domains.a.principals.companions');
    });

    it('allows a principal with companions while the key is unset', async () => {
      expect(await (await rootService()).can(bot, 'doc:read', doc1)).to.equal(true);
    });

    it("refuses it under 'refuse', and a principal without companions still gets the models' answer", async () => {
      setConfig('authz.principals.companions', 'refuse');
      const svc = await rootService();
      const d = await svc.check({ principal: bot, permission: 'doc:read', resource: doc1 });
      expect([d.allowed, d.reason?.code]).to.deep.equal([false, 'companions_refused']);
      expect(await svc.can(alice, 'doc:read', doc1)).to.equal(true);
    });

    it('a domain refuses companions its parent allows', async () => {
      setConfig(['authz', 'domains', 'strict'], { principals: { companions: 'refuse' } });
      const d = await domains();
      d.create('strict');
      expect(await (await d.service('strict')).can(bot, 'doc:read', doc1)).to.equal(false);
      expect(await (await rootService()).can(bot, 'doc:read', doc1)).to.equal(true);
    });
  });
});
