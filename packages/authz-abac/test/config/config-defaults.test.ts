import * as chai from 'chai';
import 'mocha';

import { bootConfiguration } from '@spinajs/authz-testing';
import type { IContainer } from '@spinajs/di';

import { AUTHZ_ABAC_CONFIGURATION_SCHEMA } from '../../src/index.js';

const shipped = { authz: { abac: { stores: ['ConfigPolicyStore'], policies: [], cache: { policiesCheckSeconds: 60 } } } };

const expect = chai.expect;

describe('authz-abac configuration defaults', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function abacAfterBoot(values: Record<string, unknown>): Promise<unknown> {
    const booted = await bootConfiguration(values, [AUTHZ_ABAC_CONFIGURATION_SCHEMA]);
    children.push(booted.child);
    return booted.configuration.get('authz.abac');
  }

  it('come from the schema', async () => {
    expect(shipped.authz.abac).to.deep.equal(await abacAfterBoot({}));
  });

  it('pass the schema unchanged', async () => {
    expect(await abacAfterBoot({ authz: structuredClone(shipped.authz) })).to.deep.equal(shipped.authz.abac);
  });
});
