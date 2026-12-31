import * as chai from 'chai';
import 'mocha';

import { bootConfiguration, violationPaths } from '@spinajs/authz-testing';
import type { IContainer } from '@spinajs/di';

import { AUTHZ_REBAC_CONFIGURATION_SCHEMA } from '../../src/index.js';

const shipped = {
  authz: {
    rebac: {
      store: 'DbTupleStore',
      limit: { maxDepth: 8, maxCalls: 10000 },
      namespaces: {},
      permissions: {},
      caveats: {},
    },
  },
};

const expect = chai.expect;

describe('authz-rebac configuration', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function rebacAfterBoot(values: Record<string, unknown>): Promise<unknown> {
    const booted = await bootConfiguration(values, [AUTHZ_REBAC_CONFIGURATION_SCHEMA]);
    children.push(booted.child);
    return booted.configuration.get('authz.rebac');
  }

  it('takes its defaults from the schema', async () => {
    expect(shipped.authz.rebac).to.deep.equal(await rebacAfterBoot({}));
  });

  it('keeps the defaults unchanged when an app repeats them', async () => {
    expect(await rebacAfterBoot({ authz: structuredClone(shipped.authz) })).to.deep.equal(shipped.authz.rebac);
  });

  it('keeps every form of a permission rewrite', async () => {
    const permissions = {
      shorthand: 'viewer',
      computed: { computed: 'viewer' },
      tupleToUserset: { tupleToUserset: { tupleset: 'parent', computed: 'viewer' } },
      union: { union: ['viewer', { computed: 'editor' }] },
      intersection: { intersection: ['viewer', 'editor'] },
      exclusion: { exclusion: { base: 'viewer', subtract: 'blocked' } },
    };
    const rebac = (await rebacAfterBoot({ authz: { rebac: { namespaces: { doc: { permissions } } } } })) as { namespaces: { doc: { permissions: unknown } } };

    expect(rebac.namespaces.doc.permissions).to.deep.equal(permissions);
  });

  it('refuses a rewrite with two forms or an unknown one', async () => {
    for (const view of [{ union: ['viewer'], computed: 'viewer' }, { any: ['viewer'] }]) {
      expect(await violationPaths(rebacAfterBoot({ authz: { rebac: { namespaces: { doc: { permissions: { view } } } } } }))).to.include('authz.rebac.namespaces.doc.permissions.view');
    }
  });
});
