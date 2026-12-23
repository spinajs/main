import * as chai from 'chai';
import 'mocha';

import { bootConfiguration } from '@spinajs/authz-testing';
import type { IContainer } from '@spinajs/di';

import shipped from '../../src/config/rebac.js';
import { AUTHZ_REBAC_CONFIGURATION_SCHEMA } from '../../src/index.js';

const expect = chai.expect;

describe('authz-rebac shipped config', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function rebacAfterBoot(values: Record<string, unknown>): Promise<unknown> {
    const booted = await bootConfiguration(values, [AUTHZ_REBAC_CONFIGURATION_SCHEMA]);
    children.push(booted.child);
    return booted.configuration.get('authz.rebac');
  }

  it('ships the authz.rebac defaults of the schema', async () => {
    expect(shipped.authz.rebac).to.deep.equal(await rebacAfterBoot({}));
  });

  it('passes the schema unchanged', async () => {
    expect(await rebacAfterBoot({ authz: structuredClone(shipped.authz) })).to.deep.equal(shipped.authz.rebac);
  });
});
