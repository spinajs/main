import * as chai from 'chai';
import 'mocha';

import { bootConfiguration } from '@spinajs/authz-testing';
import type { IContainer } from '@spinajs/di';

import { AUTHZ_FS_ACL_CONFIGURATION_SCHEMA } from '../src/index.js';

const shipped = { authz: { fsAcl: { connection: 'default', relations: ['owner', 'editor', 'viewer'] } } };

const expect = chai.expect;

describe('authz-fs configuration defaults', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function fsAclAfterBoot(values: Record<string, unknown>): Promise<unknown> {
    const booted = await bootConfiguration(values, [AUTHZ_FS_ACL_CONFIGURATION_SCHEMA]);
    children.push(booted.child);
    return booted.configuration.get('authz.fsAcl');
  }

  it('come from the schema', async () => {
    expect(shipped.authz.fsAcl).to.deep.equal(await fsAclAfterBoot({}));
  });

  it('pass the schema unchanged', async () => {
    expect(await fsAclAfterBoot({ authz: structuredClone(shipped.authz) })).to.deep.equal(shipped.authz.fsAcl);
  });
});
