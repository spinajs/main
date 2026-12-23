import * as chai from 'chai';
import 'mocha';
import type { IContainer } from '@spinajs/di';

import shipped from '../../src/config/authz.js';
import { childWith } from './support.js';

const expect = chai.expect;

type Section = Record<string, Record<string, unknown>>;

describe('authz shipped config', function () {
  this.timeout(30000);
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function validated(values: Record<string, unknown>): Promise<Section> {
    const { child, configuration } = await childWith(values);
    children.push(child);
    return configuration.get<Section>(['authz']);
  }

  it('ships only the authz section', () => {
    expect(Object.keys(shipped)).to.deep.equal(['authz']);
  });

  it('holds the schema defaults: validated, it equals an unconfigured authz', async () => {
    expect(await validated(shipped)).to.deep.equal(await validated({}));
  });

  it('leaves the lists with a default to the schema, because config arrays concatenate', async () => {
    expect(shipped.authz.fields).to.not.have.property('neverRead');
    expect(shipped.authz.impersonation).to.not.have.property('protectedRoles');
    const authz = await validated({});
    expect(authz.fields.neverRead).to.deep.equal(['Password']);
    expect(authz.impersonation.protectedRoles).to.deep.equal(['admin']);
  });

  it('sets no guard, whose switches would require privilegedPermission from every app', () => {
    expect(shipped.authz.admin).to.not.have.property('guard');
  });
});
