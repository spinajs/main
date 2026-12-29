import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { bootConfiguration } from '@spinajs/authz-testing';

import { AUTHZ_WORKFLOW_CONFIGURATION_SCHEMA } from '../src/index.js';

describe('authz-workflow configuration defaults', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function validated(workflow: unknown): Promise<unknown> {
    const { child, configuration } = await bootConfiguration({ authz: { workflow } }, [AUTHZ_WORKFLOW_CONFIGURATION_SCHEMA]);
    children.push(child);
    return configuration.get('authz.workflow');
  }

  it('come from the schema', async () => {
    expect(await validated(undefined)).to.deep.equal({ domain: 'root', stampedPrincipalWarning: true });
  });
});
