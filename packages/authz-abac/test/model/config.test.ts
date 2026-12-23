import 'mocha';
import { expect } from 'chai';
import { bootConfiguration, fakeModelInitContext, violationPaths } from '@spinajs/authz-testing';
import type { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import { AUTHZ_ABAC_CONFIGURATION_SCHEMA, AbacConfigBootstrapper, storesFromConfig } from '../../src/index.js';

describe('authz.abac configuration schema', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(abac: unknown): Promise<Configuration> {
    const booted = await bootConfiguration({ authz: { abac } }, [AUTHZ_ABAC_CONFIGURATION_SCHEMA]);
    children.push(booted.child);
    return booted.configuration;
  }

  const refused = (abac: unknown) => violationPaths(boot(abac));

  it('fills the defaults storesFromConfig reads', async () => {
    expect((await boot(undefined)).get('authz.abac')).to.deep.equal({ stores: ['ConfigPolicyStore'], policies: [], cache: { policiesCheckSeconds: 60 } });
  });

  it('a validated authz.abac builds its stores', async () => {
    const configuration = await boot({ stores: ['ConfigPolicyStore', 'DbPolicyStore'] });
    const ctx = fakeModelInitContext({ config: configuration.get<Record<string, unknown>>('authz.abac') });

    expect(storesFromConfig(ctx).map((s) => s.constructor.name)).to.deep.equal(['ConfigPolicyStore', 'DbPolicyStore']);
  });

  it('refuses stores and policies that are no list of store names and of objects', async () => {
    expect(await refused({ stores: 'ConfigPolicyStore' })).to.include('authz.abac.stores');
    expect(await refused({ stores: ['Nope'] })).to.include('authz.abac.stores.0');
    expect(await refused({ policies: {} })).to.include('authz.abac.policies');
    expect(await refused({ policies: ['x'] })).to.include('authz.abac.policies.0');
  });

  it('keeps authz.abac.connection for the model to refuse', async () => {
    expect((await boot({ connection: 'reporting' })).get('authz.abac.connection')).to.equal('reporting');
  });

  it('takes a cache.policiesCheckSeconds of 0 (no store check), but not a negative one, a text or a null that coercion would turn into 0', async () => {
    expect((await boot({ cache: { policiesCheckSeconds: 0 } })).get('authz.abac.cache.policiesCheckSeconds')).to.equal(0);
    expect(await refused({ cache: { policiesCheckSeconds: -1 } })).to.include('authz.abac.cache.policiesCheckSeconds');
    expect(await refused({ cache: { policiesCheckSeconds: 'soon' } })).to.include('authz.abac.cache.policiesCheckSeconds');
    expect(await refused({ cache: { policiesCheckSeconds: null } })).to.include('authz.abac.cache.policiesCheckSeconds');
  });

  it('the bootstrapper registers the schema', () => {
    const KEY = '__configurationSchema__';
    const had = DI.RootContainer.Cache.has(KEY);
    new AbacConfigBootstrapper().bootstrap();
    try {
      expect(DI.RootContainer.Cache.get(KEY)).to.include(AUTHZ_ABAC_CONFIGURATION_SCHEMA);
    } finally {
      const list = DI.RootContainer.Cache.get(KEY) as unknown[];
      list.splice(list.indexOf(AUTHZ_ABAC_CONFIGURATION_SCHEMA), 1);
      if (!had && list.length === 0) DI.uncache(KEY);
    }
  });
});
