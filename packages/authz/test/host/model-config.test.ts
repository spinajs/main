import 'mocha';
import { expect } from 'chai';
import { CONFIGURATION_SCHEMA, InvalidConfiguration } from '@spinajs/configuration';
import type { Configuration, IConfigurationSchema } from '@spinajs/configuration';
import type { IContainer } from '@spinajs/di';

import { registerModelConfiguration } from '@spinajs/authz';
import { bootConfiguration } from '@spinajs/authz-testing';

const BASE = { $id: 'test/model-config.schema.json', $configurationModule: 'authz.shapes', type: 'object', properties: { limit: { type: 'integer', minimum: 1, default: 8 } } };

describe('registerModelConfiguration', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0).reverse()) await c.dispose();
  });

  async function boot(authz: Record<string, unknown>, parent?: IContainer): Promise<{ child: IContainer; configuration: Configuration }> {
    const booted = await bootConfiguration({ authz }, [], parent);
    children.push(booted.child);
    return booted;
  }

  const schemasOf = (c: IContainer): IConfigurationSchema[] => (c.Cache.get(CONFIGURATION_SCHEMA.key, false) ?? []) as IConfigurationSchema[];

  it('answers the path of the section and fills its defaults', async () => {
    const { child, configuration } = await boot({});

    expect(registerModelConfiguration(BASE, 'billing', child)).to.equal('authz.billing');
    expect(registerModelConfiguration(BASE, 'billing.eu', child)).to.equal('authz["billing.eu"]');
    expect(configuration.get(['authz', 'billing'])).to.deep.equal({ limit: 8 });
    expect(configuration.get(['authz', 'billing.eu'])).to.deep.equal({ limit: 8 });
  });

  it('registers the schema itself for the section it names', async () => {
    const { child } = await boot({});

    expect(registerModelConfiguration(BASE, 'shapes', child)).to.equal('authz.shapes');
    expect(schemasOf(child)).to.deep.equal([BASE]);
  });

  for (const name of ['shapes', 'billing']) {
    it(`checks the section ${name} of a child Configuration below one that has it too`, async () => {
      const outer = await boot({ [name]: { limit: 2 } });
      registerModelConfiguration(BASE, name, outer.child);
      const inner = await boot({ [name]: {} }, outer.child);
      const refusing = await boot({ [name]: { limit: 3 } }, outer.child);

      registerModelConfiguration(BASE, name, inner.child);
      registerModelConfiguration(BASE, name, refusing.child);

      expect(inner.configuration.get(['authz', name])).to.deep.equal({ limit: 8 });
      expect(outer.configuration.get(['authz', name])).to.deep.equal({ limit: 2 });
      expect(() => refusing.configuration.set(`authz.${name}.limit`, 0)).to.throw(InvalidConfiguration, `authz.${name}.limit`);
    });
  }
});
