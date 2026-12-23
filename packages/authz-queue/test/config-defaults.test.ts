import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { bootConfiguration } from '@spinajs/authz-testing';

import shipped from '../src/config/authz-queue.js';
import { AUTHZ_QUEUE_CONFIGURATION_SCHEMA } from '../src/index.js';

describe('authz-queue shipped config', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function validated(queue: unknown): Promise<unknown> {
    const { child, configuration } = await bootConfiguration({ authz: { queue } }, [AUTHZ_QUEUE_CONFIGURATION_SCHEMA]);
    children.push(child);
    return configuration.get('authz.queue');
  }

  it('holds the schema defaults: validated, it equals an unconfigured authz.queue', async () => {
    expect(Object.keys(shipped)).to.deep.equal(['authz']);
    expect(await validated(shipped.authz.queue)).to.deep.equal(await validated(undefined));
  });
});
