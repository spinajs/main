import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { bootConfiguration } from '@spinajs/authz-testing';

import { AUTHZ_QUEUE_CONFIGURATION_SCHEMA } from '../src/index.js';

describe('authz-queue configuration defaults', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function validated(queue: unknown): Promise<unknown> {
    const { child, configuration } = await bootConfiguration({ authz: { queue } }, [AUTHZ_QUEUE_CONFIGURATION_SCHEMA]);
    children.push(child);
    return configuration.get('authz.queue');
  }

  it('come from the schema', async () => {
    expect(await validated(undefined)).to.deep.equal({ domain: 'root', stampedInitiatorWarning: true, systemTask: 'deny' });
  });
});
