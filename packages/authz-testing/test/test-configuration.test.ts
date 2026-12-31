import 'mocha';
import { expect } from 'chai';
import { registerConfigurationSchema } from '@spinajs/configuration';

import { testHost } from '../src/index.js';

describe('testHost.TestConfiguration', () => {
  it('sets, merges and unsets nested values', () => {
    const config = new testHost.TestConfiguration();
    config.set('a.b', 1);
    config.merge(['a'], { c: 2 });
    expect(config.get('a')).to.deep.equal({ b: 1, c: 2 });
    config.unset('a.b');
    expect(config.get('a')).to.deep.equal({ c: 2 });
  });

  it('merge() appends to an array and ignores null and undefined, as the real service does', () => {
    const config = new testHost.TestConfiguration();
    config.set('a.list', [1]);
    config.merge('a.list', [2]);
    config.merge('a.list', 3);
    config.merge('a.list', null);
    config.merge('a.list', undefined);
    expect(config.get('a.list')).to.deep.equal([1, 2, 3]);
  });

  it('reads a key it does not hold as the default a schema registered in root declares, then as defaultValue', () => {
    const schema = {
      $id: 'authz-testing/test-configuration-defaults.schema.json',
      $configurationModule: 'fixture.section',
      type: 'object',
      properties: { level: { type: 'integer', default: 3 }, nested: { type: 'object', properties: { on: { type: 'boolean', default: false } } }, list: { type: 'array', default: [] } },
    };
    registerConfigurationSchema(schema);
    const config = new testHost.TestConfiguration();
    expect(config.get('fixture.section.level')).to.equal(3);
    expect(config.get(['fixture', 'section', 'nested', 'on'])).to.equal(false);
    expect(config.get('fixture.section.missing', 'x')).to.equal('x');
    expect(config.get('fixture.section.level', 7)).to.equal(3);
    // As after a real boot: an unset section holds the defaults of its schema.
    expect(config.get('fixture.section')).to.deep.equal({ level: 3, list: [] });
    config.get<unknown[]>('fixture.section.list').push(1);
    expect(config.get('fixture.section.list')).to.deep.equal([]);
    config.set('fixture.section.level', 5);
    config.set('fixture.section.nested', null);
    expect(config.get('fixture.section.level')).to.equal(5);
    expect(config.get('fixture.section.nested')).to.equal(null);
  });

  it('fills the nested defaults of an unset object, and leaves a section that needs values from the app unset', () => {
    const nested = { type: 'object', default: {}, properties: { header: { type: 'string', default: 'x-link' }, cookie: { type: ['string', 'null'], default: null }, other: { type: 'string' } } };
    const open = { $id: 'authz-testing/test-configuration-nested.schema.json', $configurationModule: 'fixture.nested', type: 'object', properties: { links: nested } };
    const needy = { $id: 'authz-testing/test-configuration-required.schema.json', $configurationModule: 'fixture.needy', type: 'object', required: ['secret'], properties: { secret: { type: 'string' }, ttl: { type: 'integer', default: 1 } } };
    for (const schema of [open, needy]) registerConfigurationSchema(schema);
    const config = new testHost.TestConfiguration();
    expect(config.get('fixture.nested.links')).to.deep.equal({ header: 'x-link', cookie: null });
    expect(config.get('fixture.needy')).to.equal(undefined);
  });

  it('fills what a section set in part leaves out, and keeps every key the test set', () => {
    const partial = {
      $id: 'authz-testing/test-configuration-partial.schema.json',
      $configurationModule: 'fixture.partial',
      type: 'object',
      properties: { level: { type: 'integer', default: 3 }, name: { type: ['string', 'null'], default: 'x' }, nested: { type: 'object', default: {}, properties: { on: { type: 'boolean', default: true }, off: { type: 'boolean', default: false } } }, entries: { type: 'object', additionalProperties: { type: 'object', properties: { ttl: { type: 'integer', default: 1 } } } }, rows: { type: 'array', items: { type: 'object', properties: { ttl: { type: 'integer', default: 2 } } } } },
    };
    registerConfigurationSchema(partial);
    const config = new testHost.TestConfiguration();
    const set = { name: null, nested: { on: false }, extra: 1 };
    config.set('fixture.partial', set);
    expect(config.get('fixture.partial')).to.deep.equal({ level: 3, name: null, nested: { on: false, off: false }, extra: 1 });
    expect(config.get('fixture.partial.nested')).to.deep.equal({ on: false, off: false });
    expect(config.get('fixture.partial.name', 'y')).to.equal(null);
    expect(set).to.deep.equal({ name: null, nested: { on: false }, extra: 1 });
    config.set('fixture.partial', { entries: { a: {}, b: { ttl: 5 } }, rows: [{}, { ttl: 6 }] });
    expect(config.get('fixture.partial')).to.deep.include({ entries: { a: { ttl: 1 }, b: { ttl: 5 } }, rows: [{ ttl: 2 }, { ttl: 6 }] });
    expect(config.get('fixture.partial.entries.a')).to.deep.equal({ ttl: 1 });
    config.set('fixture.partial', { level: 4 });
    expect(config.get<{ partial: unknown }>('fixture').partial).to.deep.equal({ level: 4, name: 'x', nested: { on: true, off: false } });
  });

  it('refuses writes through __proto__, constructor and prototype', () => {
    const config = new testHost.TestConfiguration();
    for (const path of ['__proto__.polluted', ['a', '__proto__', 'polluted'], 'constructor.prototype.polluted']) {
      expect(() => config.set(path, true)).to.throw(/reserved segment/);
      expect(() => config.merge(path, true)).to.throw(/reserved segment/);
      expect(() => config.unset(path)).to.throw(/reserved segment/);
    }
    expect(({} as Record<string, unknown>).polluted).to.equal(undefined);
  });
});
