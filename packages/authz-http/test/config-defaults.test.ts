import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { bootConfiguration } from '@spinajs/authz-testing';

import shipped from '../src/config/authz-http.js';
import { AUTHZ_HTTP_CONFIGURATION_SCHEMA } from '../src/index.js';

describe('authz-http shipped config', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function validated(http: unknown): Promise<unknown> {
    const { child, configuration } = await bootConfiguration({ authz: { http } }, [AUTHZ_HTTP_CONFIGURATION_SCHEMA]);
    children.push(child);
    return configuration.get('authz.http');
  }

  it('holds the schema defaults of authz.http: validated, it equals an unconfigured authz.http', async () => {
    expect(await validated(shipped.authz.http)).to.deep.equal(await validated(undefined));
  });
});
