import * as chai from 'chai';
import 'mocha';
import type { IContainer } from '@spinajs/di';

import shipped from '../../src/config/authz.js';
import { childWith } from './support.js';

const defaults = {
  authz: {
    decisionLog: { mode: 'deny', allowSampleRate: 0.01, batch: { size: 100, flushMs: 1000 } },
    principals: { anonymous: { enabled: true }, companions: 'allow' },
    impersonation: { permission: 'user:impersonate' },
    fields: { write: { mode: 'strip' } },
    engine: { explain: false, modelTimeoutMs: 2000, maxDelegation: 2 },
    cache: { maxEntries: 10000, ttlSeconds: 60 },
    audit: { denials: true, runAs: true, unscoped: true },
    admin: { maxBatch: 100, backend: 'MemoryAuthzAdminBackend', permissions: {} },
    hooks: { check: false },
  },
};

const expect = chai.expect;

type Section = Record<string, Record<string, unknown>>;

describe('authz configuration defaults', function () {
  this.timeout(30000);
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function validated(values: Record<string, unknown>): Promise<Section> {
    const { child, configuration } = await childWith(values);
    children.push(child);
    return configuration.get<Section>(['authz']);
  }

  it('leave the combine algorithm to the package config', () => {
    expect(shipped).to.deep.equal({ authz: { combine: { default: { algorithm: 'deny-overrides' } } } });
  });

  it('come from the schema', async () => {
    expect(await validated(defaults)).to.deep.equal(await validated({}));
  });

  it('hold the lists an app replaces', async () => {
    const authz = await validated({});
    expect(authz.fields.neverRead).to.deep.equal(['Password']);
    expect(authz.impersonation.protectedRoles).to.deep.equal(['admin']);
  });

  it('set no guard, whose switches would require privilegedPermission from every app', async () => {
    expect((await validated({})).admin).to.not.have.property('guard');
  });
});
