import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { bootConfiguration } from '@spinajs/authz-testing';

import shipped from '../src/config/authz-workflow.js';
import { AUTHZ_WORKFLOW_CONFIGURATION_SCHEMA } from '../src/index.js';

describe('authz-workflow shipped config', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function validated(workflow: unknown): Promise<unknown> {
    const { child, configuration } = await bootConfiguration({ authz: { workflow } }, [AUTHZ_WORKFLOW_CONFIGURATION_SCHEMA]);
    children.push(child);
    return configuration.get('authz.workflow');
  }

  it('holds the schema defaults: validated, it equals an unconfigured authz.workflow', async () => {
    expect(Object.keys(shipped)).to.deep.equal(['authz']);
    expect(await validated(shipped.authz.workflow)).to.deep.equal(await validated(undefined));
  });
});
